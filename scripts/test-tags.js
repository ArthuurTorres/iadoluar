const assert = require('assert');
const {
  listTags,
  createTag,
  updateTag,
  deleteTag,
  getConversationTags,
  addConversationTag,
  removeConversationTag,
  setConversationTags,
  appendMessage,
  listConversations,
  getKanbanAndKpis,
  clearHistory,
} = require('../src/utils/context');

const TEST_PHONE = '5511999998877';

function cleanup(tagIds) {
  try { clearHistory(TEST_PHONE); } catch (_) {}
  for (const id of tagIds) {
    try { deleteTag(id); } catch (_) {}
  }
}

const createdIds = [];
try {
  // 1. Default seeded tags exist (or listTags works cleanly)
  const initialTags = listTags();
  assert(Array.isArray(initialTags), 'listTags must return an array');
  assert(initialTags.length >= 1, 'should have seeded default tags');

  // 2. Create tag
  const uniqueName = 'Teste Tag ' + Date.now();
  const created = createTag({ name: uniqueName, color: '#2563eb', category: 'origem' });
  createdIds.push(created.id);
  assert.strictEqual(created.name, uniqueName);
  assert.strictEqual(created.color, '#2563eb');
  assert.strictEqual(created.category, 'origem');

  // 3. Duplicate tag name (case-insensitive) rejected
  let dupFailed = false;
  try {
    createTag({ name: uniqueName.toUpperCase(), color: '#dc2626', category: 'geral' });
  } catch (err) {
    dupFailed = err.code === 'TAG_DUPLICATE';
  }
  assert.strictEqual(dupFailed, true, 'duplicate tag name must throw TAG_DUPLICATE');

  // 4. Update tag
  const renamed = uniqueName + ' Editada';
  const updated = updateTag(created.id, { name: renamed, color: '#0f766e', category: 'perfil' });
  assert.strictEqual(updated.name, renamed);
  assert.strictEqual(updated.color, '#0f766e');
  assert.strictEqual(updated.category, 'perfil');

  // 5. Assign tag to conversation & verify in listConversations + getKanbanAndKpis
  appendMessage(TEST_PHONE, 'user', 'Olá, testando tags');
  const assigned = addConversationTag(TEST_PHONE, created.id);
  assert.strictEqual(assigned.length, 1);
  assert.strictEqual(assigned[0].id, created.id);

  const convs = listConversations();
  const conv = convs.find((c) => c.phone_number === TEST_PHONE);
  assert(conv, 'test conversation must appear in listConversations');
  assert(Array.isArray(conv.tags) && conv.tags.some((t) => t.id === created.id), 'conversation must carry assigned tag');

  const kanban = getKanbanAndKpis(new Set());
  const kbItem = kanban.items.find((i) => i.phone_number === TEST_PHONE);
  assert(kbItem, 'test conversation must appear in getKanbanAndKpis');
  assert(Array.isArray(kbItem.tags) && kbItem.tags.some((t) => t.id === created.id), 'kanban card must carry assigned tag');

  // 6. usageCount reflects assignment
  const afterAssign = listTags().find((t) => t.id === created.id);
  assert.strictEqual(afterAssign.usageCount, 1);

  // 7. setConversationTags replaces cleanly
  const second = createTag({ name: uniqueName + ' B', color: '#db2777', category: 'status' });
  createdIds.push(second.id);
  const replaced = setConversationTags(TEST_PHONE, [second.id]);
  assert.strictEqual(replaced.length, 1);
  assert.strictEqual(replaced[0].id, second.id);

  // 8. removeConversationTag removes cleanly
  const afterRemove = removeConversationTag(TEST_PHONE, second.id);
  assert.strictEqual(afterRemove.length, 0);

  // 9. deleteTag cascades assignments
  addConversationTag(TEST_PHONE, created.id);
  assert.strictEqual(getConversationTags(TEST_PHONE).length, 1);
  const delOk = deleteTag(created.id);
  assert.strictEqual(delOk, true);
  assert.strictEqual(getConversationTags(TEST_PHONE).length, 0);

  console.log('All tag system tests passed!');
} finally {
  cleanup(createdIds);
}
