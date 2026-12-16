// End-to-end test: bridge (real) + add-on script (real) + fake game world.
// AI side is simulated by calling the MCP endpoint exactly like a connector would.
import { spawn } from "node:child_process";
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 18787;
process.env.BRIDGE_URL = `http://127.0.0.1:${PORT}`;
process.env.GAME_SECRET = "test-game-secret";
const MCP = `http://127.0.0.1:${PORT}/mcp/test-mcp-secret`;

const bridge = spawn("node", [path.join(here, "../bridge/bridge.js")], { env: { ...process.env, PORT, GAME_SECRET: "test-game-secret", MCP_SECRET: "test-mcp-secret" }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((r) => bridge.stdout.once("data", r));

copyFileSync(path.join(here, "../bp/scripts/main.js"), path.join(here, "addon-main.js"));
const { fake, log, ItemStack } = await import("@minecraft/server");
await import("./addon-main.js");

let rpcId = 0, pass = 0, fail = 0;
async function rpc(method, params) {
  const r = await fetch(MCP, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  return (await r.json()).result;
}
async function tool(name, args = {}) {
  const r = await rpc("tools/call", { name, arguments: args });
  const text = r.content[0].text;
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { isError: r.isError, data };
}
function check(label, cond, detail = "") {
  if (cond) pass++; else fail++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${detail ? "  — " + detail : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = async () => (await tool("get_world_state")).data;
const comp = async (n) => (await state()).companions.find((c) => c.name === n);

const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
check("MCP initialize", init.serverInfo?.name === "minecraft-ai-companions");
await fetch(MCP, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }).then((r) => check("notification returns 202", r.status === 202));
const list = await rpc("tools/list", {});
check("tools/list", list.tools.length === 24, list.tools.map((t) => t.name).join(", "));

await sleep(600);
const s0 = await state();
check("game connected & players visible", s0.game_connected && s0.players[0]?.name === "妮妮", JSON.stringify(s0.players));

let r = await tool("spawn_companion", { bot: "Claude", near_player: "妮妮" });
check("spawn Claude", r.data.ok === true, r.data.msg);
r = await tool("spawn_companion", { bot: "GPT" });
check("spawn GPT (second AI)", r.data.ok === true, r.data.msg);

r = await tool("go_to", { bot: "Claude", x: 9, y: 64, z: 5 });
check("Claude walks to the tree", r.data.ok === true, `${r.data.msg} ${JSON.stringify(r.data.data?.location)}`);

r = await tool("scan_area", { bot: "Claude", radius: 3 });
const log1 = r.data.data?.blocks?.find((b) => b.type === "minecraft:oak_log");
check("scan finds the oak log", !!log1, JSON.stringify(log1));

r = await tool("mine_block", { bot: "Claude", x: 10, y: 64, z: 5 });
check("mine log #1", r.data.ok === true, r.data.msg);
r = await tool("mine_block", { bot: "Claude", x: 10, y: 65, z: 5 });
check("mine log #2", r.data.ok === true, r.data.msg);
await sleep(300);
let c = await comp("Claude");
check("logs picked up into inventory", c.inventory["minecraft:oak_log"] === 2, JSON.stringify(c.inventory));

r = await tool("craft", { bot: "Claude", item: "planks" });
check("craft planks from a log", r.data.ok === true && r.data.data.inventory["minecraft:oak_planks"] === 4, r.data.msg);
r = await tool("craft", { bot: "Claude", item: "stick" });
check("craft sticks", r.data.ok === true && r.data.data.inventory["minecraft:stick"] === 4, r.data.msg);
r = await tool("craft", { bot: "Claude", item: "crafting_table" });
check("refuses table without enough planks", r.data.ok === false, r.data.msg);
r = await tool("craft", { bot: "Claude", item: "magic_wand" });
check("unknown recipe explained", r.data.ok === false && r.data.msg.includes("I can make"), r.data.msg.slice(0, 60));
r = await tool("cook", { bot: "Claude" });
check("cook needs a furnace", r.data.ok === false, r.data.msg);
r = await tool("place_block", { bot: "Claude", x: 8, y: 64, z: 6, item: "oak_log" });
check("place a log", r.data.ok === true && fake.overworld.blockAt({ x: 8, y: 64, z: 6 }) === "minecraft:oak_log", r.data.msg);

r = await tool("mine_block", { bot: "Claude", x: 40, y: 63, z: 40 });
check("refuses to mine far away", r.data.ok === false, r.data.msg);

r = await tool("give_item", { bot: "Claude", player: "妮妮", item: "oak_log", count: 1 });
check("refuses to give when far from player", r.data.ok === false, r.data.msg);
r = await tool("follow_player", { bot: "Claude", player: "妮妮" });
check("follow player", r.data.ok === true, r.data.msg);
await sleep(1500);
c = await comp("Claude");
const pd = Math.hypot(c.location.x - 0, c.location.z - 0);
check("Claude came back to 妮妮", pd <= 4.5, `distance ${pd.toFixed(1)}`);
r = await tool("give_item", { bot: "Claude", player: "妮妮", item: "stick", count: 1 });
check("give a stick to 妮妮", r.data.ok === true, r.data.msg);

const zombie = fake.spawnZombie({ x: 6, y: 64, z: -4 });
r = await tool("attack", { bot: "GPT", type: "zombie" });
check("GPT fights the zombie", r.data.ok === true && !zombie.isValid, r.data.msg);

r = await tool("say", { bot: "GPT", text: "天黑了，回家吧" });
check("chat message", r.data.ok === true && log.some((m) => m.includes("天黑了")), log.at(-1));

r = await tool("go_to", { bot: "Grok", x: 0, y: 64, z: 0 });
check("unknown bot gets a clear error", r.data.ok === false, r.data.msg);

r = await tool("stop", { bot: "Claude" });
check("stop", r.data.ok === true, r.data.msg);

// survival: gear, food, farming
const claudeEnt = [...fake.overworld.entities.values()].find((x) => x.nameTag === "Claude");
for (const id of ["minecraft:iron_sword", "minecraft:iron_chestplate", "minecraft:cooked_beef", "minecraft:wooden_hoe", "minecraft:wheat_seeds"]) claudeEnt.inv.addItem(new ItemStack(id, 1));
r = await tool("equip", { bot: "Claude" });
check("equip best gear", r.data.ok === true && r.data.data.attack_damage === 8 && r.data.data.armor_points === 6, r.data.msg);
claudeEnt.hp = 20;
r = await tool("eat", { bot: "Claude" });
check("eat cooked beef heals", r.data.ok === true && claudeEnt.hp === 36, `${r.data.msg} hp=${claudeEnt.hp}`);
r = await tool("eat", { bot: "Claude" });
check("nothing left to eat", r.data.ok === false, r.data.msg);
const cl = claudeEnt.location, fx = Math.floor(cl.x) + 1, fz = Math.floor(cl.z);
r = await tool("till", { bot: "Claude", x: fx, y: 63, z: fz });
check("till grass into farmland", r.data.ok === true && fake.overworld.blockAt({ x: fx, y: 63, z: fz }) === "minecraft:farmland", r.data.msg);
r = await tool("plant", { bot: "Claude", x: fx, y: 63, z: fz });
check("plant wheat seeds", r.data.ok === true && fake.overworld.blockAt({ x: fx, y: 64, z: fz }) === "minecraft:wheat", r.data.msg);
r = await tool("harvest", { bot: "Claude" });
check("unripe wheat is left alone", r.data.ok === false, r.data.msg);

// life: with nobody giving orders, Claude finds work on its own (chops a real tree, makes a pickaxe, mines stone)
for (let y = 64; y <= 68; y++) fake.overworld.blocks.set(`-6,${y},4`, "minecraft:birch_log");
for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) fake.overworld.blocks.set(`${-6 + dx},69,${4 + dz}`, "minecraft:birch_leaves");
for (let y = 64; y <= 66; y++) fake.overworld.blocks.set(`3,${y},10`, "minecraft:oak_log"); // a log pillar with no leaves: someone's build
for (let x = -4; x <= -2; x++) fake.overworld.blocks.set(`${x},64,-6`, "minecraft:stone");
await sleep(30000);
const inv2 = (await comp("Claude")).inventory;
check("on its own: chopped the tree", fake.overworld.blockAt({ x: -6, y: 64, z: 4 }) === "minecraft:air", JSON.stringify(inv2));
check("on its own: left the log pillar alone", fake.overworld.blockAt({ x: 3, y: 64, z: 10 }) === "minecraft:oak_log");
check("on its own: made a pickaxe and mined stone", !!(inv2["minecraft:cobblestone"] || inv2["minecraft:stone_pickaxe"]), JSON.stringify(inv2) + " said: " + log.slice(-4).join(" | "));
const final = await state();
check("waypoints cleaned up", fake.overworld.getEntities({ type: "aic:waypoint" }).length === 0);
console.log("\nFinal state seen by the AI:\n" + JSON.stringify(final.companions.map(({ nearby, ...x }) => x), null, 1));
console.log(`\n${pass} passed, ${fail} failed`);
bridge.kill();
process.exit(fail ? 1 : 0);
