#!/usr/bin/env node
// Bridge between Bedrock Dedicated Server (the add-on script) and AI apps (MCP).
// No dependencies. Run: GAME_SECRET=... MCP_SECRET=... node bridge.js
//   POST /game/sync            <- the add-on script, every second (header X-Game-Secret)
//   POST /mcp/<MCP_SECRET>     <- Claude / ChatGPT / Grok connectors (Streamable HTTP, JSON responses)
import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { readFileSync, statSync, appendFileSync, existsSync, readdirSync, createReadStream } from "node:fs";
import { execFileSync } from "node:child_process";

// ---------- world backups (made by backup.sh into /opt/mcai/backups) ----------
const BACKUPS = "/opt/mcai/backups";
function backupList() {
  try {
    return readdirSync(BACKUPS).filter((f) => f.endsWith(".tar.gz"))
      .map((f) => { const st = statSync(`${BACKUPS}/${f}`); return { file: f, mb: Math.round(st.size / 1048576 * 10) / 10, time: st.mtime.toISOString() }; })
      .sort((a, b) => b.time.localeCompare(a.time));
  } catch { return []; }
}
function backupStatus() { try { return readFileSync(`${BACKUPS}/status.txt`, "utf8").slice(-1500); } catch { return "no backup yet"; } }
function startBackup() {
  spawn("systemd-run", ["--collect", "--quiet", "/usr/local/bin/mcai-backup"], { detached: true, stdio: "ignore" }).unref();
}
function backupTool(action) {
  if (action === "now") {
    try { startBackup(); } catch (err) { return { isError: true, text: `Could not start the backup: ${err}` }; }
    return { text: `Backup started: the game server stops for ~30-60 s (players get disconnected), packs the worlds and add-ons, checks the file and starts again. Then the file can be downloaded on a phone at <connector base URL>/backup/<the MCP secret from the connector URL>/ (a page with download links). Check progress with backup_world action "list".` };
  }
  return { text: JSON.stringify({ download_page: "/backup/<MCP secret>/  (same host as the connector URL)", status: backupStatus(), backups: backupList() }, null, 1) };
}
function backupPage(res) {
  const rows = backupList().map((b) => `<li><a href="${encodeURIComponent(b.file)}">${b.file}</a> · ${b.mb} MB</li>`).join("") || "<li>还没有备份</li>";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><title>世界备份</title>
<body style="font:17px -apple-system,sans-serif;max-width:640px;margin:24px auto;padding:0 16px">
<h2>妮妮的世界备份</h2><p>点文件名下载 → 存到「文件」App。最上面是最新的。</p><ul style="line-height:2">${rows}</ul>
<form method=post action="now"><button style="font-size:17px;padding:10px 18px">立刻再备份一份</button></form>
<p style="color:#888">备份时服务器会停 30–60 秒，在玩的人会掉线。</p><pre style="white-space:pre-wrap;color:#555">${backupStatus().replace(/</g, "&lt;")}</pre></body>`);
}

// what the last mcai-update did (packs installed, errors) — written by update.sh
// only shown for 15 minutes after an update, so everyday look-arounds stay short (cheaper for the AI)
function serverInfo() {
  try {
    if (Date.now() - statSync("/opt/mcai/status.txt").mtimeMs > 15 * 60 * 1000) return undefined;
    let out = readFileSync("/opt/mcai/status.txt", "utf8").slice(-2500);
    try { if (Date.now() - statSync("/opt/mcai/addon-check.txt").mtimeMs < 15 * 60 * 1000) out += "\n" + readFileSync("/opt/mcai/addon-check.txt", "utf8").slice(-6000); } catch {}
    return out;
  } catch { return undefined; }
}

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
const GAME_SECRET = process.env.GAME_SECRET ?? "change-me";
const MCP_SECRET = process.env.MCP_SECRET ?? "change-me-too";
const WAIT_MS = { default: 8000, go_to: 30000, attack: 30000, pick_up: 45000, mine_block: 30000 };

let latestState = null;
let lastSync = 0;
let gameError = "";
const queue = [];              // commands waiting to be picked up by the game
const waiters = new Map();     // command id -> resolve()
const recentResults = [];      // last few results, for get_world_state
const events = [];             // things that happened in the game (chat, fights, players joining...)
let eventSeq = 0;
const cursors = new Map();     // bot -> last event seq it has seen
const eventWaiters = new Set();

const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const gameOnline = () => Date.now() - lastSync < 5000;

function enqueue(bot, action, args, waitMs) {
  const id = randomUUID();
  queue.push({ id, bot, action, args });
  return new Promise((resolve) => {
    const t = setTimeout(() => { waiters.delete(id); resolve({ ok: null, msg: "No reply from the game yet. The action may still be running; check get_world_state." }); }, waitMs);
    waiters.set(id, (r) => { clearTimeout(t); resolve(r); });
  });
}

// ---------- commands that only the server console can run, or whose answer only the console sees ----------
// (op/deop/allowlist; locate prints coordinates as text, which a script never gets back)
const CONSOLE = "/opt/mcai/console";
const CONSOLE_CMDS = /^(op|deop|allowlist|whitelist|kick|list|locate|permission|stop|save|reload|changesetting)\b/i;
async function consoleCommand(cmd) {
  let line = cmd.trim().replace(/^\//, "").replace(/[\r\n]/g, " ");
  if (!line) return { isError: true, text: "Empty command" };
  // run it where the player is (locate, ~ coordinates, @s), except console-only commands
  const p = latestState?.players?.[0]?.name;
  if (!CONSOLE_CMDS.test(line) || /^locate\b/i.test(line)) {
    if (p && !/^execute\b/i.test(line)) line = `execute as "${p}" at @s run ${line}`;
    else if (/^locate\b/i.test(line)) return { isError: true, text: "No player is online to search from." };
  }
  const since = Math.floor(Date.now() / 1000) - 1;
  try { appendFileSync(CONSOLE, line + "\n"); }
  catch (err) { return { isError: true, text: `Could not reach the server console: ${err}` }; }
  await new Promise((r) => setTimeout(r, 2000));
  let out = "";
  try { out = execFileSync("journalctl", ["-u", "mcai-bds", "--since", `@${since}`, "-o", "cat", "--no-pager"], { encoding: "utf8", timeout: 5000 }); }
  catch (err) { out = ""; }
  const lines = out.split("\n").map((l) => l.trim()).filter((l) => l && !/Running AutoCompaction|Profiler|^NO LOG FILE/i.test(l)).slice(-12);
  return { text: JSON.stringify({ ok: true, ran: line, server_said: lines.length ? lines : ["(nothing printed)"] }) };
}

// The server only lets in players on the allow-list, so whoever joins gets operator (cheats, /locate, /tp...).
// op only works while the player is online, so do it when they show up.
const opped = new Set();
function autoOp(players) {
  for (const p of players ?? []) {
    if (!p?.name || opped.has(p.name)) continue;
    opped.add(p.name);
    try { appendFileSync(CONSOLE, `op "${String(p.name).replace(/"/g, "")}"\n`); } catch {}
  }
}

// ---------- MCP tool definitions ----------
const BOT = { type: "string", description: "Your companion's name, e.g. Claude, GPT or Grok. Each AI controls its own companion." };
const XYZ = { x: { type: "integer" }, y: { type: "integer" }, z: { type: "integer" } };
const tools = [
  { name: "get_world_state", action: null, description: "See the game: players and their positions/health, your companion's position, health, inventory, mode and nearby mobs, time of day. Call this first and whenever you need to look around.", inputSchema: { type: "object", properties: {} } },
  { name: "spawn_companion", action: "spawn", description: "Bring your companion into the world next to a player. Do this once before other actions.", inputSchema: { type: "object", properties: { bot: BOT, near_player: { type: "string", description: "Player name; omit for the first online player" }, x: { type: "integer", description: "Optional: spawn at this x/z instead (drops from the sky)" }, y: { type: "integer" }, z: { type: "integer" } }, required: ["bot"] } },
  { name: "say", action: "say", description: "Say something in the in-game chat as your companion.", inputSchema: { type: "object", properties: { bot: BOT, text: { type: "string" } }, required: ["bot", "text"] } },
  { name: "go_to", action: "go_to", description: "Walk to a block position. Waits until arrival (up to 30 s).", inputSchema: { type: "object", properties: { bot: BOT, ...XYZ }, required: ["bot", "x", "y", "z"] } },
  { name: "follow_player", action: "follow", description: "Keep following a player until stop is called.", inputSchema: { type: "object", properties: { bot: BOT, player: { type: "string" } }, required: ["bot"] } },
  { name: "stop", action: "stop", description: "Stop walking, following or fighting, and stay there until told otherwise (follow_player, or go_to for another spot). It still defends the player and itself.", inputSchema: { type: "object", properties: { bot: BOT }, required: ["bot"] } },
  { name: "boat", action: "boat", description: "Get in or out of a boat. board: takes the nearest empty boat, or puts down one from the bag, or sits behind the player, or makes one from 5 planks. While in its own boat the companion rows after the player by itself, go_to rows to a place, and attack rows up to the target. It also boards and leaves by itself when the player does.", inputSchema: { type: "object", properties: { bot: BOT, action: { type: "string", enum: ["board", "leave"] } }, required: ["bot", "action"] } },
  { name: "fish", action: "fish", description: "Go fishing: makes a rod if it has none (3 sticks + 2 string + crafting table), walks to open water within 32 blocks and keeps fishing by itself (returns at once). Same rules as the player: 5-30 s a bite, mostly fish, 5% treasure such as a name tag or saddle, and the rod wears out. It stays there when the player goes away (keep it near home, which is always loaded). get_world_state shows the catch under fishing. action: start (default) or stop. until = stop when this item is caught, e.g. name_tag.", inputSchema: { type: "object", properties: { bot: BOT, action: { type: "string", enum: ["start", "stop"] }, until: { type: "string" } }, required: ["bot"] } },
  { name: "pick_up", action: "pick_up", description: "Pick something up (walks, swims, dives for sunken things, within 24 blocks). The companion never picks things up on its own, only what its own mining, chopping, harvesting or hunting drops. Omit item when the player says 给你 / throws you something: it takes just the last things she threw at it, or waits 30 s for them, and leaves the rest. item = fetch exactly that item id from the ground, only when she asks for it. get_world_state lists what lies around under dropped_items.", inputSchema: { type: "object", properties: { bot: BOT, item: { type: "string" } }, required: ["bot"] } },
  { name: "mine_block", action: "mine_block", description: "Break a block within 5 blocks of your companion and pick up the drops (e.g. chop a log). Same rules as the player: it needs a good enough pickaxe in the bag (deepslate and diamond: steel; sulfur ore: diamond), takes as long as it takes a player, and wears the tool out.", inputSchema: { type: "object", properties: { bot: BOT, ...XYZ }, required: ["bot", "x", "y", "z"] } },
  { name: "place_block", action: "place_block", description: "Place a block from your companion's inventory at an empty spot within 5 blocks.", inputSchema: { type: "object", properties: { bot: BOT, ...XYZ, item: { type: "string", description: "e.g. oak_planks" } }, required: ["bot", "x", "y", "z", "item"] } },
  { name: "attack", action: "attack", description: "Fight the nearest monster (or the nearest mob of one type, e.g. zombie) until it is gone. Waits up to 30 s. Only when the player asks or is in danger: the companion already defends the player and itself when hurt.", inputSchema: { type: "object", properties: { bot: BOT, type: { type: "string" } }, required: ["bot"] } },
  { name: "give_item", action: "give_item", description: "Drop items from your companion's inventory at a player's feet (must be within 6 blocks).", inputSchema: { type: "object", properties: { bot: BOT, player: { type: "string" }, item: { type: "string" }, count: { type: "integer" } }, required: ["bot", "player", "item"] } },
  { name: "wait_for_event", action: null, description: "Sleep until something happens in the game (a player chats or joins/leaves, a fight starts or ends, a companion gets hurt or stuck), then return those events. Use this in a loop when you are playing on your own, instead of polling. Returns an empty list after timeout_seconds.", inputSchema: { type: "object", properties: { bot: BOT, timeout_seconds: { type: "integer", description: "1-110, default 50" } }, required: ["bot"] } },
  { name: "run_command", action: "command", description: "Run a Minecraft game command on the server as admin, without a slash: e.g. 'difficulty easy', 'time set day', 'weather clear', 'gamerule keepinventory true', 'op <player>', 'tp <player> <x> <y> <z>'. 'locate structure village' (or locate biome ...) searches from the player and returns the coordinates in server_said. Only do this when the player asks or clearly wants it.", inputSchema: { type: "object", properties: { bot: BOT, command: { type: "string" } }, required: ["command"] } },
  { name: "update_server", action: null, description: "Pull the latest companion code from GitHub and restart the game server and this bridge (players get disconnected for ~20 s; reconnect and respawn your companion afterwards). Only when asked to update.", inputSchema: { type: "object", properties: {} } },
  { name: "backup_world", action: null, description: "Back up the whole world (all worlds, add-on packs, server settings) into a .tar.gz the player can download on her phone. action: \"now\" (stops the server ~30-60 s, players get disconnected) or \"list\" (show backups and progress). A backup also runs by itself every day at 06:17 Tokyo time when nobody is playing; the last 7 are kept.", inputSchema: { type: "object", properties: { action: { type: "string", enum: ["now", "list"] } }, required: ["action"] } },
  { name: "drop", action: "drop", description: "Throw items away onto the ground where your companion stands (go outside first, so they do not land at the player's feet); it will not pick them up again. item = an item id, or \"junk\" for all stone, dirt, seeds, leaf litter and the like. count optional (default: all).", inputSchema: { type: "object", properties: { bot: BOT, item: { type: "string" }, count: { type: "integer" } }, required: ["bot", "item"] } },
  { name: "craft", action: "craft", description: "Craft from your companion's own inventory (bigger items need a crafting table in the bag or within 4 blocks). Items: fishing_rod, planks (from any logs, or e.g. oak_planks), stick, crafting_table, boat, chest, furnace, torch, bread, bed, shield, bowl, ladder, iron_door, wooden_door (oak), lever, stone_button, stone_pressure_plate, wooden/stone/iron/diamond _pickaxe/_axe/_sword/_shovel/_hoe, and leather/copper/golden/iron _helmet (5) /_chestplate (8) /_leggings (7) /_boots (4). It puts better armor on by itself. times = how many times to repeat.", inputSchema: { type: "object", properties: { bot: BOT, item: { type: "string" }, times: { type: "integer" } }, required: ["bot", "item"] } },
  { name: "cook", action: "cook", description: "Cook/smelt raw meat, fish, potatoes, raw ores, sand or cobblestone in your companion's inventory. Needs a furnace item in the inventory and fuel (coal, charcoal, planks or logs). item = only that raw item (e.g. beef); omit to cook everything.", inputSchema: { type: "object", properties: { bot: BOT, item: { type: "string" } }, required: ["bot"] } },
  { name: "equip", action: "equip", description: "Put on a weapon (sword/axe/trident/mace) or armor from your companion's inventory. Omit item to put on the best gear it has. Better weapon = more damage, armor = takes less damage. The companion also does this by itself every ~10 s.", inputSchema: { type: "object", properties: { bot: BOT, item: { type: "string", description: "e.g. iron_sword, iron_chestplate" } }, required: ["bot"] } },
  { name: "unequip", action: "unequip", description: "Take off gear back into the inventory. slot: weapon, head, chest, legs, feet or all.", inputSchema: { type: "object", properties: { bot: BOT, slot: { type: "string" } }, required: ["bot"] } },
  { name: "eat", action: "eat", description: "Eat food from your companion's inventory to fill its hunger bar (0-20, shown as food in get_world_state). Health comes back slowly by itself only while food is 18 or more; at 0 it loses health. Omit item to eat what fits best. The companion also eats by itself when hungry; it has to find its own food (hunt, cook, harvest) or be given some.", inputSchema: { type: "object", properties: { bot: BOT, item: { type: "string" } }, required: ["bot"] } },
  { name: "drink", action: "drink", description: "Drink a potion from the inventory: healing, regeneration, strength, fire resistance, swiftness... kind = part of the potion name to pick one; omit for the first potion. The companion drinks healing potions by itself when nearly dead.", inputSchema: { type: "object", properties: { bot: BOT, kind: { type: "string" } }, required: ["bot"] } },
  { name: "chest", action: "chest", description: "Use a chest/barrel/shulker box within 5 blocks. action: look (list contents), put (from your inventory into it) or take (out of it). item/count optional (default: everything).", inputSchema: { type: "object", properties: { bot: BOT, ...XYZ, action: { type: "string", enum: ["look", "put", "take"] }, item: { type: "string" }, count: { type: "integer" } }, required: ["bot", "x", "y", "z", "action"] } },
  { name: "till", action: "till", description: "Turn dirt/grass at x,y,z into farmland (needs a hoe in the inventory; keep water within 4 blocks).", inputSchema: { type: "object", properties: { bot: BOT, ...XYZ }, required: ["bot", "x", "y", "z"] } },
  { name: "plant", action: "plant", description: "Plant a seed on the farmland block at x,y,z. seed: wheat_seeds (default), carrot, potato, beetroot_seeds, pumpkin_seeds, melon_seeds.", inputSchema: { type: "object", properties: { bot: BOT, ...XYZ, seed: { type: "string" } }, required: ["bot", "x", "y", "z"] } },
  { name: "harvest", action: "harvest", description: "Harvest every ripe wheat/carrot/potato/beetroot within radius (1-6, default 5) of your companion, pick up the drops and replant.", inputSchema: { type: "object", properties: { bot: BOT, radius: { type: "integer" } }, required: ["bot"] } },
  { name: "scan_area", action: "scan", description: "List block types around your companion (radius 1-6) with the nearest position of each. Use it to find trees, ores, water, etc.", inputSchema: { type: "object", properties: { bot: BOT, radius: { type: "integer" } }, required: ["bot"] } },
];

async function callTool(name, args = {}) {
  const t = tools.find((x) => x.name === name);
  if (!t) return { isError: true, text: `Unknown tool ${name}` };
  if (t.name === "wait_for_event") return waitForEvent(String(args.bot ?? "anon"), args.timeout_seconds);
  if (t.name === "backup_world") return backupTool(args.action);
  // older chats only know run_command: "backup" / "backup list" are handled here, not sent to the game
  if (t.name === "run_command" && /^\/?(mcai-)?backup\b/i.test(String(args.command ?? "").trim()))
    return backupTool(/list|status|列表/i.test(args.command) ? "list" : "now");
  const fishCmd = t.name === "run_command" && String(args.command ?? "").trim().match(/^\/?fish(?:\s+(stop|start))?(?:\s+until\s+(\S+))?$/i);
  if (fishCmd) return callTool("fish", { bot: args.bot ?? "Claude", action: fishCmd[1]?.toLowerCase(), until: fishCmd[2] });
  // run_command "lang-missing": the add-on text lines still in English after add_chinese.py
  if (t.name === "run_command" && /^\/?lang-missing\b/i.test(String(args.command ?? "").trim())) {
    try { return { text: readFileSync("/opt/mcai/lang-missing.txt", "utf8") || "(nothing missing)" }; } catch { return { text: "no lang-missing.txt yet" }; }
  }
  // run_command "mob-info hermit_crab": what an add-on mob's animations/model/behaviour are (read-only)
  const mob = t.name === "run_command" && String(args.command ?? "").trim().match(/^\/?mob-info\s+(?:[a-z0-9_]+:)?([a-z0-9_]+)(?:\s+(\d+))?$/i);
  if (mob) {
    try {
      const out = execFileSync("python3", ["/opt/mcai/repo/tools/mob_info.py", "/opt/mcai/repo", "/opt/mcai/bds", mob[1].toLowerCase()], { encoding: "utf8", timeout: 20000, maxBuffer: 8e6 });
      const size = 14000, page = Math.max(1, Number(mob[2] ?? 1)), pages = Math.ceil(out.length / size) || 1;
      return { text: `page ${page}/${pages}\n` + out.slice((page - 1) * size, page * size) };
    } catch (err) { return { isError: true, text: `mob-info failed: ${String(err.stderr || err).slice(-800)}` }; }
  }
  if (t.name === "update_server") {
    try { spawn("systemd-run", ["--collect", "--quiet", "/usr/local/bin/mcai-update"], { detached: true, stdio: "ignore" }).unref(); }
    catch (err) { return { isError: true, text: `Could not start the update: ${err}` }; }
    return { text: "Update started. The server restarts in a few seconds; wait ~40 s, then check get_world_state." };
  }
  if (!t.action) {
    if (!latestState) return { isError: true, text: JSON.stringify({ error: "The game has not connected to the bridge yet.", server_info: serverInfo() }, null, 1) };
    return { text: JSON.stringify({ game_connected: gameOnline(), seconds_since_update: Math.round((Date.now() - lastSync) / 1000), game_error: gameError || undefined, ...latestState, recent_results: recentResults.slice(-4), server_info: serverInfo() }, null, 1) };
  }
  if (!args.bot && t.action !== "command") return { isError: true, text: "bot is required" };
  // every game command goes through the server console when there is one, so the AI sees what the game answered
  if (t.action === "command" && existsSync(CONSOLE)) return consoleCommand(String(args.command ?? ""));
  if (!gameOnline()) return { isError: true, text: "The game server is not connected right now." };
  const { bot, ...rest } = args;
  const r = await enqueue(String(bot ?? "server").slice(0, 24), t.action, rest, WAIT_MS[t.action] ?? WAIT_MS.default);
  return { isError: r.ok === false, text: JSON.stringify(r) };
}

function waitForEvent(bot, timeoutS = 50) {
  const ms = Math.max(1, Math.min(110, Number(timeoutS) || 50)) * 1000;
  const take = () => {
    const from = cursors.get(bot) ?? 0;
    const fresh = events.filter((e) => e.seq > from);
    if (events.length) cursors.set(bot, events[events.length - 1].seq);
    return fresh.map(({ seq, ...e }) => e);
  };
  const now = take();
  if (now.length) return Promise.resolve({ text: JSON.stringify({ events: now }) });
  return new Promise((resolve) => {
    const done = () => { eventWaiters.delete(done); clearTimeout(t); resolve({ text: JSON.stringify({ events: take(), game_connected: gameOnline() }) }); };
    const t = setTimeout(done, ms);
    eventWaiters.add(done);
  });
}

// ---------- MCP (JSON-RPC over HTTP POST) ----------
async function handleRpc(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return null; // notification
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "minecraft-ai-companions", version: "0.1.0" }, instructions: "You control a companion character in a Minecraft Bedrock world shared with the user. Use get_world_state to look around, then act. On its own (mode \"life\") the companion already plays like a player near the user: chops trees, mines stone and ores, crafts tools, cooks, harvests, hunts when out of food, fights monsters. You do not need to micro-manage it; any order you give pauses its own plans for a minute. Chat words the player can use without you: 过来 (come along), 干活/自己玩 (go do things), 停 (stop), 给我 (hand over items)." });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: tools.map(({ action, ...t }) => t) });
    case "tools/call": {
      const r = await callTool(params?.name, params?.arguments);
      return ok({ content: [{ type: "text", text: r.text }], isError: !!r.isError });
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 2e6) req.destroy(); });
    req.on("end", () => resolve(s));
    req.on("error", reject);
  });
}
function send(res, code, obj, headers = {}) {
  res.writeHead(code, { "Content-Type": "application/json", ...headers });
  res.end(obj === undefined ? "" : JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "POST" && url.pathname === "/game/sync") {
      if (!same(req.headers["x-game-secret"] ?? "", GAME_SECRET)) return send(res, 403, { error: "bad secret" });
      const body = JSON.parse((await readBody(req)) || "{}");
      latestState = body.state ?? latestState;
      autoOp(latestState?.players);
      gameError = body.last_error ?? "";
      lastSync = Date.now();
      for (const ev of body.events ?? []) {
        events.push({ seq: ++eventSeq, ...ev }); if (events.length > 200) events.shift();
      }
      if ((body.events ?? []).length) for (const w of [...eventWaiters]) w();
      for (const r of body.results ?? []) {
        recentResults.push(r); if (recentResults.length > 30) recentResults.shift();
        waiters.get(r.id)?.(r); waiters.delete(r.id);
      }
      return send(res, 200, { commands: queue.splice(0, 20) });
    }
    if (url.pathname === `/mcp/${MCP_SECRET}`) {
      if (req.method === "GET") return send(res, 405, { error: "SSE stream not supported; use POST" }, { Allow: "POST" });
      if (req.method === "DELETE") return send(res, 200, {});
      if (req.method !== "POST") return send(res, 405, {});
      let msg;
      try { msg = JSON.parse(await readBody(req)); } catch { return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
      const sessionHeader = { "Mcp-Session-Id": req.headers["mcp-session-id"] ?? randomUUID() };
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map(handleRpc))).filter(Boolean);
        return out.length ? send(res, 200, out, sessionHeader) : send(res, 202, undefined, sessionHeader);
      }
      const out = await handleRpc(msg);
      return out ? send(res, 200, out, sessionHeader) : send(res, 202, undefined, sessionHeader);
    }
    const bk = url.pathname.match(new RegExp(`^/backup/${MCP_SECRET}/(.*)$`));
    if (bk) {
      const f = decodeURIComponent(bk[1]);
      if (f === "") return backupPage(res);
      if (f === "now" && req.method === "POST") { try { startBackup(); } catch {} res.writeHead(303, { Location: "./" }); return res.end(); }
      const list = backupList();
      const pick = f === "latest" ? list[0] : list.find((b) => b.file === f);
      if (!pick) return send(res, 404, { error: "no such backup" });
      const p = `${BACKUPS}/${pick.file}`;
      res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": statSync(p).size, "Content-Disposition": `attachment; filename="${pick.file}"` });
      return createReadStream(p).pipe(res);
    }
    if (url.pathname === "/health") return send(res, 200, { ok: true, game_connected: gameOnline(), players_online: gameOnline() ? (latestState?.players ?? []).map((p) => p.name) : [] });
    send(res, 404, { error: "not found" });
  } catch (err) {
    send(res, 500, { error: String(err) });
  }
});

server.listen(PORT, HOST, () => console.log(`bridge on http://${HOST}:${PORT}  (MCP path /mcp/${MCP_SECRET.slice(0, 3)}…)`));
