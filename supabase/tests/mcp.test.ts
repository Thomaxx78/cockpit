// Tests du connecteur Claude (serveur MCP), sans réseau ni base réelle.
// Lancer : npm run test:ai

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleMessage, type RpcResponse } from '../functions/mcp/server.ts';
import { memoryRepo } from '../functions/ai-chat/repo.ts';
import type { Task } from '../functions/ai-chat/domain.ts';

const NOW = new Date('2026-10-22T10:00:00+02:00');

const seed = () => ({
  subjects: [
    { id: 'moon', name: 'S-Partners — Moon', category: 'Projet IA', status: 'En cours', summary: '', confirmed: '', hypothesis: '', questions: '', people: '', next_step: '', due_date: null, origin: '', color: '#2563eb', notes: '', position: 1 },
  ],
  tasks: [
    { id: 't1', name: 'Réparer le portail', subject_id: null, status: 'À faire', priority: 'P2', owner: '', due_date: '2026-10-20', position: 1 },
    { id: 't2', name: 'Demander le CR à Arthur', subject_id: 'moon', status: 'À faire', priority: 'P1', owner: 'Arthur', due_date: null, position: 2 },
  ] as Task[],
});

let n = 0;
const rpc = async (repo: ReturnType<typeof memoryRepo>, method: string, params?: unknown) =>
  (await handleMessage(repo, { jsonrpc: '2.0', id: ++n, method, params }, NOW)) as RpcResponse;
const call = async (repo: ReturnType<typeof memoryRepo>, name: string, args: unknown = {}) =>
  (await rpc(repo, 'tools/call', { name, arguments: args })).result as { content: { text: string }[]; isError?: boolean };

test('initialize : version négociée, outils annoncés, date du jour dans les instructions', async () => {
  const repo = memoryRepo(seed());
  const r = (await rpc(repo, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })).result as Record<string, any>;
  assert.equal(r.protocolVersion, '2025-06-18');
  assert.ok(r.capabilities.tools);
  assert.match(r.instructions, /2026-10-22/);
  const unknown = (await rpc(repo, 'initialize', { protocolVersion: '1999-01-01' })).result as Record<string, any>;
  assert.equal(unknown.protocolVersion, '2025-11-25');
});

test('notifications : aucune réponse ; méthode inconnue : erreur -32601', async () => {
  const repo = memoryRepo(seed());
  assert.equal(await handleMessage(repo, { jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await rpc(repo, 'foo/bar')).error?.code, -32601);
  assert.equal((await handleMessage(repo, { id: 1, method: 'ping' } as never))?.error?.code, -32600);
});

test('tools/list : schémas complets et annotations', async () => {
  const tools = ((await rpc(memoryRepo(seed()), 'tools/list')).result as { tools: any[] }).tools;
  const byName = new Map(tools.map(t => [t.name, t]));
  assert.ok(byName.has('list_tasks') && byName.has('confirm_proposal') && byName.has('cancel_proposal'));
  assert.equal(byName.get('list_tasks').annotations.readOnlyHint, true);
  assert.equal(byName.get('delete_task').annotations.destructiveHint, true);
  assert.equal(byName.get('list_tasks').inputSchema.type, 'object');
  assert.ok(byName.get('list_tasks').inputSchema.properties.query.description, 'les descriptions de champs sont conservées');
});

test('lecture : list_tasks renvoie les actions', async () => {
  const r = await call(memoryRepo(seed()), 'list_tasks', { query: 'portail' });
  assert.ok(!r.isError);
  assert.match(r.content[0].text, /Réparer le portail/);
});

test('écriture simple : exécutée directement', async () => {
  const repo = memoryRepo(seed());
  const r = await call(repo, 'create_task', { name: 'Relancer Paul', priority: 'P1', due_date: '2026-10-23' });
  assert.ok(!r.isError, r.content[0].text);
  assert.ok(repo.data.tasks.some(t => (t as Task).name === 'Relancer Paul'));
});

test('validation : erreur renvoyée comme résultat isError, rien n’est écrit', async () => {
  const repo = memoryRepo(seed());
  const r = await call(repo, 'update_task', { task_id: 'nope', status: 'Terminé' });
  assert.equal(r.isError, true);
  assert.equal(repo.data.tasks.length, 2);
  assert.equal((await call(repo, 'outil_inexistant')).isError, true);
  assert.equal((await call(repo, 'list_tasks', [1, 2])).isError, true);
});

test('suppression : proposition, puis confirm_proposal exécute une seule fois', async () => {
  const repo = memoryRepo(seed());
  const p = await call(repo, 'delete_task', { task_id: 't1' });
  assert.ok(!p.isError, p.content[0].text);
  assert.equal(repo.data.tasks.length, 2, 'rien supprimé avant confirmation');
  const id = /id : (\w+)/.exec(p.content[0].text)![1];
  const c = await call(repo, 'confirm_proposal', { proposal_id: id });
  assert.ok(!c.isError, c.content[0].text);
  assert.equal(repo.data.tasks.length, 1);
  assert.equal((await call(repo, 'confirm_proposal', { proposal_id: id })).isError, true, 'pas de double exécution');
});

test('cancel_proposal : rien n’est modifié et la proposition ne peut plus être confirmée', async () => {
  const repo = memoryRepo(seed());
  const p = await call(repo, 'delete_task', { task_id: 't2' });
  const id = /id : (\w+)/.exec(p.content[0].text)![1];
  await call(repo, 'cancel_proposal', { proposal_id: id });
  assert.equal((await call(repo, 'confirm_proposal', { proposal_id: id })).isError, true);
  assert.equal(repo.data.tasks.length, 2);
});
