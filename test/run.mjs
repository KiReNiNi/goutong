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
check("tools/list", list.tools.length === 29, list.tools.map((t) => t.name).join(", "));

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
let claudeEnt = [...fake.overworld.entities.values()].find((x) => x.nameTag === "Claude");
for (const id of ["minecraft:iron_sword", "minecraft:iron_chestplate", "minecraft:cooked_beef", "minecraft:wooden_hoe", "minecraft:wheat_seeds"]) claudeEnt.inv.addItem(new ItemStack(id, 1));
r = await tool("equip", { bot: "Claude" });
check("equip best gear", r.data.ok === true && r.data.data.attack_damage === 8 && r.data.data.armor_points === 6, r.data.msg);
const hunger = (f, x = 0) => claudeEnt.setDynamicProperty("aic_food", JSON.stringify({ f, s: 0, x })), foodNow = () => JSON.parse(claudeEnt.getDynamicProperty("aic_food")).f;
claudeEnt.hp = 40; hunger(20);
r = await tool("eat", { bot: "Claude" });
check("hunger: not eating when full", r.data.ok === false, r.data.msg);
claudeEnt.hp = 20; hunger(10);
await sleep(700);
check("hunger: eats by itself when hungry", foodNow() >= 17 && !claudeEnt.inv.slots.some((x) => x?.typeId === "minecraft:cooked_beef"), `food ${foodNow()}`);
await sleep(2000);
check("hunger: well fed = heals slowly, and that costs food", claudeEnt.hp > 20 && claudeEnt.hp < 36, `hp ${claudeEnt.hp} food ${foodNow()}`);
claudeEnt.hp = 20; hunger(12); await sleep(1500);
check("hunger: no healing when not fed", claudeEnt.hp === 20, `hp ${claudeEnt.hp}`);
claudeEnt.hp = 10; hunger(0); await sleep(2500);
check("hunger: starving hurts and it says so", claudeEnt.hp < 10 && claudeEnt.hp >= 2 && log.some((m) => m.includes("我饿了")), `hp ${claudeEnt.hp}`);
claudeEnt.hp = 40; hunger(19);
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
fake.fire("chat", { sender: fake.players[0], message: "Claude 干活" });
await sleep(30000);
const inv2 = (await comp("Claude")).inventory;
check("on its own: chopped the tree", fake.overworld.blockAt({ x: -6, y: 64, z: 4 }) === "minecraft:air", JSON.stringify(inv2));
check("on its own: left the log pillar alone", fake.overworld.blockAt({ x: 3, y: 64, z: 10 }) === "minecraft:oak_log");
check("on its own: made a pickaxe and mined stone", !!(inv2["minecraft:cobblestone"] || inv2["minecraft:stone_pickaxe"]), JSON.stringify(inv2) + " said: " + log.slice(-4).join(" | "));
// boats: a lake from x=100, with an island in the way
await tool("stop", { bot: "GPT" });
const W = fake.overworld;
for (let x = 100; x <= 190; x++) for (let z = -20; z <= 20; z++) for (let y = 46; y <= 63; y++) W.blocks.set(`${x},${y},${z}`, "minecraft:water");
for (let x = 125; x <= 128; x++) for (let z = -5; z <= 5; z++) W.blocks.set(`${x},63,${z}`, "minecraft:stone"), W.blocks.set(`${x},64,${z}`, "minecraft:stone");
const nini = fake.players[0], ride = (b, r) => b.getComponent("minecraft:rideable").addRider(r), off = (b, r) => b.getComponent("minecraft:rideable").ejectRider(r);
const gap = () => Math.hypot(claudeEnt.location.x - nini.location.x, claudeEnt.location.z - nini.location.z);
const [gpt] = W.getEntities({ type: "aic:companion" }).filter((x) => x.nameTag === "GPT"); gpt.remove();
nini.location = { x: 103, y: 63.6, z: 0 }; claudeEnt.location = { x: 105, y: 63.6, z: 2 }; claudeEnt.inv = new claudeEnt.inv.constructor(27);
const b1 = W.spawnEntity("minecraft:boat", { x: 103, y: 63.6, z: 0 }), b2 = W.spawnEntity("minecraft:boat", { x: 108, y: 63.6, z: 2 });
await tool("follow_player", { bot: "Claude", player: "妮妮" });
ride(b1, nini);
await sleep(1500);
check("boat: 妮妮 gets in, Claude takes the empty boat", claudeEnt.vehicle === b2);
b1.location = { x: 150, y: 63.6, z: 0 };
await sleep(4000);
check("boat: rows after her around the island", gap() <= 7, `gap ${gap().toFixed(1)}`);
fake.deadBoats = true; b1.location = { x: 175, y: 63.6, z: 10 };
await sleep(3500);
check("boat: still follows when pushing does nothing", gap() <= 7 && claudeEnt.vehicle === b2, `gap ${gap().toFixed(1)}`);
fake.deadBoats = false;
r = await tool("go_to", { bot: "Claude", x: 150, y: 63, z: 12 });
check("boat: go_to rows there", r.data.ok === true && Math.abs(claudeEnt.location.x - 150) < 6, r.data.msg);
await tool("follow_player", { bot: "Claude", player: "妮妮" });
off(b1, nini); nini.location = { x: 193, y: 64, z: 10 };
await sleep(4000);
check("boat: gets out when she goes ashore", !claudeEnt.vehicle && W.entities.has(b2.id), `gap ${gap().toFixed(1)}`);
b2.remove(); nini.location = { x: 180, y: 63.6, z: 0 }; claudeEnt.location = { x: 182, y: 63.6, z: 0 }; b1.location = { x: 180, y: 63.6, z: 0 }; ride(b1, nini);
await sleep(800);
check("boat: no spare boat, sits behind her", claudeEnt.vehicle === b1 && b1.riders[0] === nini);
r = await tool("boat", { bot: "Claude", action: "leave" });
check("boat: leave", r.data.ok === true && !claudeEnt.vehicle, r.data.msg);
claudeEnt.inv.addItem(new ItemStack("minecraft:oak_planks", 5));
r = await tool("craft", { bot: "Claude", item: "boat" });
check("boat needs a crafting table", r.data.ok === false, r.data.msg);
claudeEnt.inv.addItem(new ItemStack("minecraft:crafting_table", 1));
r = await tool("craft", { bot: "Claude", item: "boat" });
check("craft a boat", r.data.ok === true && r.data.data.inventory["minecraft:oak_boat"] === 1, r.data.msg);
claudeEnt.location = { x: 178, y: 63.6, z: 3 };
r = await tool("boat", { bot: "Claude", action: "board" });
await sleep(300);
check("boat: puts down its own and gets in", claudeEnt.vehicle && claudeEnt.vehicle !== b1, r.data.msg);
r = await tool("boat", { bot: "Claude", action: "leave" });
c = await comp("Claude");
check("boat: takes its own boat back", c.inventory["minecraft:oak_boat"] === 1, JSON.stringify(c.inventory));
// mining by the player's rules
await tool("stop", { bot: "Claude" }); await sleep(200);
off(b1, nini); nini.location = { x: 60, y: 64, z: 60 }; claudeEnt.location = { x: 60, y: 64, z: 62 }; claudeEnt.inv = new claudeEnt.inv.constructor(27);
const at = (x, t) => W.blocks.set(`${x},64,64`, t);
at(60, "minecraft:deepslate"); at(61, "5fs_br:sulfur_ore"); at(62, "minecraft:stone");
claudeEnt.inv.addItem(new ItemStack("minecraft:iron_pickaxe", 1));
r = await tool("mine_block", { bot: "Claude", x: 60, y: 64, z: 64 });
check("rules: iron pickaxe can't do deepslate", r.data.ok === false && r.data.msg.includes("steel"), r.data.msg);
r = await tool("mine_block", { bot: "Claude", x: 62, y: 64, z: 64 });
const pickNow = () => claudeEnt.inv.slots.find((x) => x?.typeId.endsWith("_pickaxe"));
check("rules: stone works and wears the pickaxe", r.data.ok === true && pickNow().dmg === 1, `${r.data.msg} damage ${pickNow()?.dmg}`);
claudeEnt.inv.slots.find((x) => x?.typeId === "minecraft:iron_pickaxe").dmg = 249; at(62, "minecraft:stone");
r = await tool("mine_block", { bot: "Claude", x: 62, y: 64, z: 64 });
check("rules: a used-up pickaxe breaks", r.data.ok === true && !pickNow(), log.at(-1));
claudeEnt.inv.addItem(new ItemStack("5fs_br:steel_pickaxe", 1, 5));
const t0 = Date.now(); r = await tool("mine_block", { bot: "Claude", x: 60, y: 64, z: 64 });
check("rules: steel does deepslate, and it takes time", r.data.ok === true && Date.now() - t0 >= 120, `${r.data.msg} ${Date.now() - t0} ms`);
r = await tool("mine_block", { bot: "Claude", x: 61, y: 64, z: 64 });
check("rules: sulfur needs diamond", r.data.ok === false && r.data.msg.includes("diamond"), r.data.msg);
r = await tool("give_item", { bot: "Claude", player: "妮妮", item: "5fs_br:steel_pickaxe" });
check("rules: hands over the pickaxe", r.data.ok === true, r.data.msg);
const lying = W.getEntities({ type: "minecraft:item" }).find((x) => x.itemStack.typeId === "5fs_br:steel_pickaxe");
check("rules: a given tool keeps its wear", lying?.itemStack.dmg === 6, String(lying?.itemStack.dmg)); lying?.remove();
await tool("unequip", { bot: "Claude" }); claudeEnt.inv = new claudeEnt.inv.constructor(27);
claudeEnt.inv.addItem(new ItemStack("minecraft:iron_sword", 1, 10)); await tool("equip", { bot: "Claude" });
fake.spawnZombie({ x: 61, y: 64, z: 63 }); await tool("attack", { bot: "Claude", type: "zombie" });
await tool("unequip", { bot: "Claude" });
check("rules: fighting wears the sword", claudeEnt.inv.slots.find((x) => x?.typeId === "minecraft:iron_sword")?.dmg > 10, String(claudeEnt.inv.slots.find((x) => x?.typeId === "minecraft:iron_sword")?.dmg));
claudeEnt.inv.addItem(new ItemStack("minecraft:diamond", 3)); claudeEnt.inv.addItem(new ItemStack("minecraft:stick", 2)); claudeEnt.inv.addItem(new ItemStack("minecraft:crafting_table", 1));
r = await tool("craft", { bot: "Claude", item: "diamond_pickaxe" });
check("rules: diamond pickaxe needs steel rods", r.data.ok === false, r.data.msg);

// armor: making it, being dressed by the player, the gear page
const { ui } = await import("@minecraft/server-ui");
nini.location = { x: 62, y: 64, z: 62 }; claudeEnt.location = { x: 61, y: 64, z: 62 }; await tool("stop", { bot: "Claude" });
claudeEnt.inv = new claudeEnt.inv.constructor(27);
claudeEnt.inv.addItem(new ItemStack("minecraft:copper_ingot", 12));
r = await tool("craft", { bot: "Claude", item: "copper_chestplate" });
check("armor: needs a crafting table", r.data.ok === false, r.data.msg);
claudeEnt.inv.addItem(new ItemStack("minecraft:crafting_table", 1));
r = await tool("craft", { bot: "Claude", item: "copper_chestplate" });
check("armor: makes a copper chestplate from 8", r.data.ok === true && r.data.data.inventory["minecraft:copper_ingot"] === 4, r.data.msg);
r = await tool("craft", { bot: "Claude", item: "copper_helmet" });
check("armor: not enough for a helmet", r.data.ok === false, r.data.msg);
r = await tool("craft", { bot: "Claude", item: "diamond_chestplate" });
check("armor: no cheap diamond armor", r.data.ok === false, r.data.msg.slice(0, 60));
await tool("equip", { bot: "Claude" });
const gear = () => JSON.parse(claudeEnt.getDynamicProperty("aic_equip")), hand = new ItemStack("minecraft:iron_chestplate", 1, 40);
hand.ench = [{ type: { id: "protection" }, level: 2 }]; nini.inv.setItem(0, hand);
const tap = () => fake.fire("tap", { player: nini, target: claudeEnt, itemStack: nini.inv.getItem(nini.selectedSlotIndex), cancel: false });
let ev = tap(); tap(); await sleep(100);
check("armor: tap with a chestplate puts it on", ev.cancel && gear().chest === "minecraft:iron_chestplate" && gear().wear.chest === 40, JSON.stringify(gear()));
check("armor: the old one goes back to her hand", nini.inv.getItem(0)?.typeId === "minecraft:copper_chestplate", nini.inv.getItem(0)?.typeId);
nini.inv.setItem(0, undefined); await sleep(150);
check("armor: a normal tap still opens the bag", tap().cancel === false);
nini.inv.setItem(0, new ItemStack("minecraft:iron_sword", 1)); await sleep(150);
check("armor: tapping with a sword doesn't give it away", tap().cancel === false && nini.inv.getItem(0)?.typeId === "minecraft:iron_sword");
nini.inv.setItem(0, undefined); nini.inv.setItem(3, new ItemStack("minecraft:iron_boots", 1)); nini.isSneaking = true;
ui.answers = ["胸甲", "脱下来", "靴子", "穿上", null]; ev = tap(); await sleep(200);
const got = nini.inv.slots.find((x) => x?.typeId === "minecraft:iron_chestplate");
check("gear page: takes the chestplate off, enchantment and wear kept", ev.cancel && !gear().chest && got?.dmg === 40 && got?.ench?.[0]?.type.id === "protection" && got.ench[0].level === 2, JSON.stringify(got));
check("gear page: puts boots on", gear().feet === "minecraft:iron_boots" && !nini.inv.getItem(3), JSON.stringify(ui.shown.at(-1)));
// building: never a page, it moves out of the way instead
ui.shown = []; nini.inv.setItem(0, new ItemStack("minecraft:cobblestone", 9));
for (const sneak of [true, false]) {
  nini.isSneaking = sneak; claudeEnt.location = { x: nini.location.x + 1.2, y: 64, z: nini.location.z }; await sleep(150);
  ev = tap(); await sleep(60);
  check(`building: tap with a block (sneaking ${sneak}) = no page, steps aside`, ev.cancel && !ui.shown.length && gap() >= 2, `gap ${gap().toFixed(1)}`);
}
claudeEnt.location = { ...nini.location }; await sleep(150);
check("in the way: doesn't stand on her", gap() >= 2 && gap() < 8, `gap ${gap().toFixed(1)}`);
{ // she digs a shaft 4 deep: it waits outside, and leaves when it lands in it
  const px = 80, pz = 80, was = { ...nini.location };
  for (let y = 60; y <= 63; y++) W.blocks.set(`${px},${y},${pz}`, "minecraft:air");
  claudeEnt.location = { x: px + 3.5, y: 64, z: pz + 0.5 }; nini.location = { x: px + 0.5, y: 60, z: pz + 0.5 };
  await tool("follow_player", { bot: "Claude", player: "妮妮" }); await sleep(900);
  check("shaft: waits outside", claudeEnt.location.y >= 63.9 && gap() > 1.6, `gap ${gap().toFixed(1)} y ${claudeEnt.location.y}`);
  claudeEnt.location = { x: px + 0.5, y: 62, z: pz + 0.5 }; await sleep(200);
  check("shaft: gets out when it lands in it", claudeEnt.location.y >= 63.9 && gap() > 1.6, `gap ${gap().toFixed(1)} y ${claudeEnt.location.y}`);
  await tool("stop", { bot: "Claude" }); nini.location = was; claudeEnt.location = { x: was.x - 3, y: 64, z: was.z };
}
nini.inv.setItem(0, undefined);
nini.isSneaking = false; ui.shown = []; ui.answers = ["busy", "busy", null];
fake.fire("chat", { sender: nini, message: "Claude 装备栏" }); await sleep(500);
check("gear page: opens from chat once the screen is free", ui.shown.length === 3, String(ui.shown.length));
await tool("unequip", { bot: "Claude" });
check("unequip still works", !gear().feet && claudeEnt.inv.slots.some((x) => x?.typeId === "minecraft:iron_boots"));

// what she throws away stays there; what she throws to it is taken
claudeEnt.inv = new claudeEnt.inv.constructor(27); nini.inv = new nini.inv.constructor(36);
fake.fire("chat", { sender: nini, message: "Claude 干活" });
const at2 = (dx) => ({ x: claudeEnt.location.x + dx, y: 64, z: claudeEnt.location.z });
const junk = fake.toss(nini, new ItemStack("minecraft:cobblestone", 9), at2(1)), rocks = fake.toss(nini, new ItemStack("5fs_br:small_rocks", 5), at2(1));
const gift = fake.toss(nini, new ItemStack("minecraft:iron_helmet", 1), at2(1)), away = fake.toss(nini, new ItemStack("minecraft:emerald", 1), at2(5.5));
const loot = W.spawnItem(new ItemStack("minecraft:bone", 1), at2(1));
await sleep(4500);
check("throwing: nothing is picked up on its own", junk.isValid && rocks.isValid && gift.isValid && away.isValid && loot.isValid);
r = await tool("pick_up", { bot: "Claude" });
check("给你: takes the gift, leaves junk and loot", r.data.ok === true && !gift.isValid && junk.isValid && rocks.isValid && loot.isValid, r.data.msg);
away.remove();
r = await tool("pick_up", { bot: "Claude" });
check("给你: nothing thrown yet, says so and leaves loot", /NOT picked/.test(r.data.msg) && loot.isValid, r.data.msg);
const late = fake.toss(nini, new ItemStack("minecraft:bucket", 1), at2(2)); await sleep(1500);
check("给你: takes what is thrown right after", !late.isValid && loot.isValid && junk.isValid);
r = await tool("pick_up", { bot: "Claude", item: "cobblestone" });
check("throwing: named junk can be fetched", r.data.ok === true && !junk.isValid && rocks.isValid, r.data.msg);
fake.fire("chat", { sender: nini, message: "Claude 别捡了" }); await sleep(800);
check("chat: 别捡 doesn't make it pick up", rocks.isValid && loot.isValid, log.at(-1));
fake.fire("chat", { sender: nini, message: "Claude 捡起来" }); await sleep(100);
rocks.remove(); loot.remove(); await tool("stop", { bot: "Claude" });

{ // told to stop: stays there, even long after the AI's last order, and next to a tree and loot
  const e = [...W.entities.values()].find((x) => x.nameTag === "Claude"), at0 = { ...e.location }, x0 = Math.floor(at0.x) + 6, z0 = Math.floor(at0.z);
  for (let y = 64; y <= 66; y++) W.blocks.set(`${x0},${y},${z0}`, "minecraft:birch_log");
  W.blocks.set(`${x0},67,${z0}`, "minecraft:birch_leaves");
  const bone = W.spawnItem(new ItemStack("minecraft:bone", 1), { x: at0.x + 7, y: 64, z: at0.z });
  await tool("stop", { bot: "Claude" }); await sleep(64000);
  check("stop: stays put over a minute later", Math.hypot(e.location.x - at0.x, e.location.z - at0.z) < 0.5 && bone.isValid, JSON.stringify(e.location));
  bone.remove(); for (let y = 64; y <= 67; y++) W.blocks.delete(`${x0},${y},${z0}`);
}
{ // throwing junk away
  const e = [...W.entities.values()].find((x) => x.nameTag === "Claude"); e.inv = new e.inv.constructor(27);
  for (const [id, n] of [["tuff", 64], ["leaf_litter", 4], ["emerald", 4]]) e.inv.addItem(new ItemStack("minecraft:" + id, n));
  r = await tool("drop", { bot: "Claude", item: "junk" }); fake.fire("chat", { sender: nini, message: "Claude 干活" }); await sleep(1000);
  const x = (await comp("Claude")).inventory;
  check("drop: junk is gone and stays gone, emeralds stay", r.data.ok === true && !x["minecraft:tuff"] && !x["minecraft:leaf_litter"] && x["minecraft:emerald"] === 4, JSON.stringify(x));
  await tool("stop", { bot: "Claude" });
}
// one body, nothing lost: death, a body left behind, two bodies
const body = () => W.getEntities({ type: "aic:companion" }).filter((x) => x.nameTag === "Claude");
const lyingAround = (id) => W.getEntities({ type: "minecraft:item" }).filter((x) => x.itemStack.typeId === id).length;
const fill = (e) => { e.inv = new e.inv.constructor(27); e.inv.addItem(new ItemStack("minecraft:lapis_lazuli", 57)); e.setDynamicProperty("aic_equip", JSON.stringify({ chest: "minecraft:iron_chestplate", wear: { chest: 7 } })); };
const okBag = async () => { const x = await comp("Claude"); return x.inventory["minecraft:lapis_lazuli"] === 57 && x.equipment.chest === "minecraft:iron_chestplate"; };
let me = body()[0]; me.hp = 40; fill(me); await sleep(900);
me.applyDamage(99); await sleep(100);
check("body: dies, nothing left on the ground", body().length === 0 && lyingAround("minecraft:lapis_lazuli") === 0);
await tool("spawn_companion", { bot: "Claude", near_player: "妮妮" }); await sleep(1100); me = body()[0];
check("body: everything back after death, gear too", await okBag());
W.entities.delete(me.id); await sleep(100); // unloaded far away, not dead
await tool("spawn_companion", { bot: "Claude", near_player: "妮妮" }); await sleep(1100);
check("body: left behind = the new one has everything", body().length === 1 && body()[0] !== me && await okBag());
W.entities.set(me.id, me); fake.fire("load", { entity: me }); await sleep(100);
check("body: the old one goes away without doubling things", body().length === 1 && body()[0] !== me && !me.inv.slots.some(Boolean) && await okBag());
const twin = W.spawnEntity("aic:companion", { ...body()[0].location }); twin.nameTag = "Claude"; twin.inv.addItem(new ItemStack("minecraft:emerald", 4)); await sleep(1200);
check("body: two bodies become one with both bags", body().length === 1 && (await comp("Claude")).inventory["minecraft:emerald"] === 4 && await okBag());
await tool("unequip", { bot: "Claude" });
await tool("stop", { bot: "Claude" });

// swimming: no boats around
claudeEnt = body()[0]; b1.remove(); claudeEnt.inv = new claudeEnt.inv.constructor(27); claudeEnt.hp = 40;
nini.location = { x: 150, y: 63.2, z: 10 }; claudeEnt.location = { x: 170, y: 63.2, z: 10 };
await tool("follow_player", { bot: "Claude", player: "妮妮" });
await sleep(1800);
check("swim: follows her through water", gap() <= 5, `gap ${gap().toFixed(1)}`);
W.spawnItem(new ItemStack("minecraft:cod", 3), { x: 145, y: 47, z: 12 });
await sleep(350);
let deep = await comp("Claude");
check("sees dropped items", deep.dropped_items?.[0]?.item === "minecraft:cod", JSON.stringify(deep.dropped_items));
claudeEnt.minY = 99; claudeEnt.maxUnder = 0;
r = await tool("pick_up", { bot: "Claude", item: "cod" });
check("swim: dives for a sunken item", r.data.ok === true && claudeEnt.minY < 52, `${r.data.msg} deepest ${claudeEnt.minY.toFixed(1)}`);
await sleep(1500);
check("swim: comes back up for air", claudeEnt.maxUnder < 300 && claudeEnt.location.y > 60, `longest ${claudeEnt.maxUnder} ticks under, now y ${claudeEnt.location.y.toFixed(1)}`);
const shark = fake.spawnZombie({ x: 158, y: 55, z: 5 });
r = await tool("attack", { bot: "Claude", type: "zombie" });
check("swim: fights under water", r.data.ok === true && !shark.isValid, r.data.msg);
r = await tool("go_to", { bot: "Claude", x: 165, y: 50, z: 0 });
check("swim: go_to under water", r.data.ok === true && Math.abs(claudeEnt.location.y - 50) <= 4, `${r.data.msg} y ${claudeEnt.location.y.toFixed(1)}`);
claudeEnt.under = 0; claudeEnt.maxUnder = 0; nini.location = { x: 166, y: 48, z: 0 };
await tool("follow_player", { bot: "Claude", player: "妮妮" });
await sleep(6000);
check("swim: doesn't drown staying with her at the bottom", claudeEnt.maxUnder < 300, `longest ${claudeEnt.maxUnder} ticks`);
nini.location = { x: 194, y: 64, z: 0 };
await sleep(4000);
check("swim: climbs out on land", gap() <= 5, `gap ${gap().toFixed(1)} y ${claudeEnt.location.y.toFixed(1)}`);
await tool("stop", { bot: "Claude" });

// fishing: makes a rod, stays at the water when she leaves, rod wears, monsters don't lure it away
W.getTopmostBlock ??= ({ x, z }) => { for (let y = 90; y > 40; y--) { const t = W.blockAt({ x, y, z }); if (t && t !== "minecraft:air") return { typeId: t, location: { x, y, z } }; } };
claudeEnt.inv = new claudeEnt.inv.constructor(27); claudeEnt.hp = 40; claudeEnt.location = { x: 200, y: 64, z: 0 }; nini.location = { x: 202, y: 64, z: 0 };
r = await tool("fish", { bot: "Claude" });
check("fish: needs a rod or materials", r.data.ok === false, r.data.msg);
for (const [id, n] of [["stick", 5], ["string", 4], ["crafting_table", 1]]) claudeEnt.inv.addItem(new ItemStack("minecraft:" + id, n));
r = await tool("run_command", { command: "fish" });
check("fish: makes a rod and goes (via run_command)", r.data.ok === true, r.data.msg);
nini.location = { x: 0, y: 64, z: 60 };
await sleep(25000); c = await comp("Claude");
const n1 = Object.values(c.fishing?.caught ?? {}).reduce((a, x) => a + x, 0);
check("fish: catches things while she is far away", c.mode === "fish" && n1 >= 3 && Math.abs(c.location.x - 191) <= 2, `${JSON.stringify(c.fishing)} at ${JSON.stringify(c.location)}`);
const far1 = fake.spawnZombie({ x: 199, y: 64, z: 0 }); await sleep(400);
check("fish: doesn't run after a monster that is further off", (await comp("Claude")).mode === "fish" && far1.isValid); far1.remove();
const near1 = fake.spawnZombie({ x: claudeEnt.location.x + 2, y: 64, z: claudeEnt.location.z }); await sleep(500);
check("fish: a monster close by is left alone until it hits", near1.isValid);
fake.fire("hurt", { hurtEntity: claudeEnt, damage: 1, damageSource: { damagingEntity: near1 } }); await sleep(3000);
check("fish: deals with one next to it, then fishes on", !near1.isValid && (await comp("Claude")).mode === "fish");
r = await tool("fish", { bot: "Claude", action: "stop" });
check("fish: stop", r.data.ok === true && !(await comp("Claude")).fishing, JSON.stringify(r.data.data));
// no picking fights
claudeEnt.hp = 40; claudeEnt.location = { x: 205, y: 64, z: 10 }; nini.location = { x: 207, y: 64, z: 10 }; await tool("follow_player", { bot: "Claude", player: "妮妮" });
const z1 = fake.spawnZombie({ x: 211, y: 64, z: 10 }); await sleep(1500);
check("peace: a monster near her is not attacked", z1.isValid && (await comp("Claude")).mode !== "attack");
fake.fire("hurt", { hurtEntity: nini, damage: 1, damageSource: { damagingEntity: z1 } }); await sleep(3000);
check("peace: it is once it hurts her", !z1.isValid);
const z2 = fake.spawnZombie({ x: claudeEnt.location.x + 12, y: 64, z: claudeEnt.location.z });
fake.fire("hurt", { hurtEntity: claudeEnt, damage: 1, damageSource: { damagingEntity: z2 } }); await sleep(800);
check("peace: shot from afar, doesn't run at it", z2.isValid && (await comp("Claude")).mode !== "attack");
const z3 = fake.spawnZombie({ x: claudeEnt.location.x + 2, y: 64, z: claudeEnt.location.z });
fake.fire("hurt", { hurtEntity: claudeEnt, damage: 1, damageSource: { damagingEntity: z3 } }); z3.location.x += 9; await sleep(600);
check("peace: doesn't chase one that gets away", z3.isValid && (await comp("Claude")).mode !== "attack", (await comp("Claude")).mode);
z2.remove(); z3.remove();
const vil = W.spawnEntity("minecraft:villager_v2", { x: claudeEnt.location.x + 1, y: 64, z: claudeEnt.location.z });
r = await tool("attack", { bot: "Claude" });
check("peace: attack without a type never picks a villager", r.data.ok === false && vil.isValid, r.data.msg); vil.remove();
await tool("stop", { bot: "Claude" });
await sleep(300);
const final = await state();
check("waypoints cleaned up", fake.overworld.getEntities({ type: "aic:waypoint" }).length === 0);
console.log("\nFinal state seen by the AI:\n" + JSON.stringify(final.companions.map(({ nearby, ...x }) => x), null, 1));
console.log(`\n${pass} passed, ${fail} failed`);
bridge.kill();
process.exit(fail ? 1 : 0);
