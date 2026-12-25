import test from 'node:test';
import assert from 'node:assert/strict';
import { activePersonFor, createPeopleController, recordKey } from '../src/peopleController.ts';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function person(workspaceId, id, name, updatedAt, overrides = {}) {
  return {
    workspaceId,
    id,
    name,
    role: 'Engineer',
    email: `${id}@example.com`,
    channel: 'internal',
    updatedAt,
    ...overrides,
  };
}

function message(workspaceId, personId, id, body, overrides = {}) {
  return {
    id,
    workspaceId,
    personId,
    channel: 'internal',
    direction: 'outbound',
    body,
    deliveryStatus: 'sent',
    createdAt: 1000,
    ...overrides,
  };
}

test('failed people_list shows an error state and Retry contacts reloads and selects the newest contact', async () => {
  let listCalls = 0;
  const invoke = async (command, args) => {
    if (command === 'people_list') {
      listCalls += 1;
      if (listCalls === 1) throw new Error('simulated contacts failure');
      return [
        person('company', 'leo', 'Leo Park', 1000),
        person('company', 'maya', 'Maya Lin', 2000),
      ];
    }
    if (command === 'messages_list') {
      return args.personId === 'maya' ? [message('company', 'maya', 'm1', 'hello from maya')] : [];
    }
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });

  await controller.setWorkspace('company');
  assert.deepEqual(controller.getState().people, []);
  assert.match(controller.getState().peopleError, /simulated contacts failure/);
  assert.equal(controller.getState().peopleLoading, false);
  assert.equal(activePersonFor(controller.getState()), undefined);

  await controller.refreshContacts();
  await flush();
  const state = controller.getState();
  assert.deepEqual(state.people?.map((item) => item.id), ['maya', 'leo']);
  assert.equal(state.selectedId, 'maya');
  assert.equal(state.peopleError, '');
  assert.equal(state.messageState.key, 'company:maya');
  assert.equal(state.messageState.error, '');
  assert.deepEqual(state.messageState.items?.map((item) => item.body), ['hello from maya']);
  assert.equal(listCalls, 2);
});

test('refreshing contacts keeps the selected conversation when it still exists', async () => {
  const controller = createPeopleController({ invoke: async (command, args) => {
    if (command === 'people_list') return [person('company', 'maya', 'Maya', 2000), person('company', 'leo', 'Leo', 1000)];
    if (command === 'messages_list') return [message('company', args.personId, 'm1', args.personId)];
    throw new Error('unexpected command ' + command);
  } });
  await controller.setWorkspace('company');
  await controller.selectPerson('leo');
  await controller.refreshContacts();
  await flush();
  assert.equal(controller.getState().selectedId, 'leo');
  assert.equal(controller.getState().messageState.key, 'company:leo');
});

test('pending people_list response cannot overwrite a successful people_upsert', async () => {
  const initialList = deferred();
  let listCalls = 0;
  const base = [
    person('company', 'maya', 'Maya Lin', 2000),
    person('company', 'leo', 'Leo Park', 1000),
  ];
  const zed = person('company', 'zed', 'Zed', 4000);
  const invoke = async (command, args) => {
    if (command === 'people_list') {
      listCalls += 1;
      return listCalls === 1 ? initialList.promise : [...base, zed];
    }
    if (command === 'people_upsert') return { ...args, updatedAt: 4000 };
    if (command === 'messages_list') return [];
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });

  const initial = controller.setWorkspace('company');
  assert.equal(controller.getState().peopleLoading, true);
  controller.toggleAdding();
  controller.updateAddForm({ newName: 'Zed', newRole: 'QA', newEmail: 'zed@example.com' });
  const added = await controller.addPerson();
  await flush();
  assert.equal(added, true);
  assert.equal(controller.getState().selectedId, 'zed');
  assert.deepEqual(controller.getState().people?.map((item) => item.id), ['zed', 'maya', 'leo']);
  assert.equal(controller.getState().notice, 'Added Zed.');
  assert.equal(controller.getState().adding, false);
  assert.equal(controller.getState().addBusy, false);
  assert.equal(listCalls, 2);

  // The delayed pre-add list resolves after the upsert and must be ignored.
  initialList.resolve(base);
  await initial;
  await flush();
  assert.equal(controller.getState().selectedId, 'zed');
  assert.deepEqual(controller.getState().people?.map((item) => item.id), ['zed', 'maya', 'leo']);
  assert.equal(controller.getState().notice, 'Added Zed.');
  assert.equal(controller.getState().peopleError, '');
});

test('failed add keeps form values and contacts intact and reports malformed results', async () => {
  let upsertResult = null;
  const contacts = [person('company', 'maya', 'Maya Lin', 2000)];
  const invoke = async (command) => {
    if (command === 'people_list') return contacts;
    if (command === 'messages_list') return [];
    if (command === 'people_upsert') {
      if (upsertResult === 'throw') throw new Error('simulated upsert failure');
      return upsertResult;
    }
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });
  await controller.setWorkspace('company');
  controller.toggleAdding();
  controller.updateAddForm({ newName: 'Zed', newRole: 'QA', newEmail: 'zed@example.com', newChannel: 'slack' });

  upsertResult = 'throw';
  assert.equal(await controller.addPerson(), false);
  let state = controller.getState();
  assert.match(state.addError, /simulated upsert failure/);
  assert.equal(state.addBusy, false);
  assert.equal(state.adding, true);
  assert.equal(state.newName, 'Zed');
  assert.equal(state.newRole, 'QA');
  assert.equal(state.newEmail, 'zed@example.com');
  assert.equal(state.newChannel, 'slack');
  assert.equal(state.selectedId, 'maya');
  assert.deepEqual(state.people?.map((item) => item.id), ['maya']);

  upsertResult = { workspaceId: 'other', id: 'zed', name: 'Zed' };
  assert.equal(await controller.addPerson(), false);
  state = controller.getState();
  assert.match(state.addError, /malformed contact/);
  assert.equal(state.adding, true);
  assert.equal(state.newName, 'Zed');
});

test('switching workspace invalidates a pending add and resets add form and notice', async () => {
  const upsert = deferred();
  const invoke = async (command, args) => {
    if (command === 'people_list') {
      return args.workspaceId === 'company'
        ? [person('company', 'maya', 'Maya Lin', 2000)]
        : [person('personal', 'lyra', 'LYRA', 1000)];
    }
    if (command === 'people_upsert') return upsert.promise;
    if (command === 'messages_list') return [];
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });
  await controller.setWorkspace('company');
  controller.toggleAdding();
  controller.updateAddForm({ newName: 'Alice' });
  const pendingAdd = controller.addPerson();
  await flush();
  assert.equal(controller.getState().addBusy, true);

  await controller.setWorkspace('personal');
  await flush();
  let state = controller.getState();
  assert.equal(state.workspaceId, 'personal');
  assert.equal(state.selectedId, 'lyra');
  assert.equal(state.adding, false);
  assert.equal(state.addBusy, false);
  assert.equal(state.newName, '');

  upsert.resolve(person('company', 'alice', 'Alice', 9999));
  assert.equal(await pendingAdd, false);
  await flush();
  state = controller.getState();
  assert.equal(state.workspaceId, 'personal');
  assert.equal(state.selectedId, 'lyra');
  assert.deepEqual(state.people?.map((item) => item.id), ['lyra']);
  assert.equal(state.notice, '');
});

test('delayed messages_list for a previous contact cannot overwrite the newly selected thread', async () => {
  const mayaMessages = deferred();
  const invoke = async (command, args) => {
    if (command === 'people_list') {
      return [
        person('company', 'maya', 'Maya Lin', 2000),
        person('company', 'leo', 'Leo Park', 1000),
      ];
    }
    if (command === 'messages_list') {
      return args.personId === 'maya'
        ? mayaMessages.promise
        : [message('company', 'leo', 'l1', 'hello from leo')];
    }
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });
  await controller.setWorkspace('company');
  assert.equal(controller.getState().messageState.key, 'company:maya');
  assert.equal(controller.getState().messageState.loading, true);

  await controller.selectPerson('leo');
  await flush();
  assert.equal(controller.getState().selectedId, 'leo');
  assert.equal(controller.getState().messageState.key, 'company:leo');
  assert.deepEqual(controller.getState().messageState.items?.map((item) => item.body), ['hello from leo']);

  mayaMessages.resolve([message('company', 'maya', 'm1', 'stale maya history')]);
  await flush();
  assert.equal(controller.getState().selectedId, 'leo');
  assert.equal(controller.getState().messageState.key, 'company:leo');
  assert.deepEqual(controller.getState().messageState.items?.map((item) => item.body), ['hello from leo']);
});

test('Retry messages reloads only the selected contact thread and keeps selection', async () => {
  let leoCalls = 0;
  let peopleCalls = 0;
  const messageCalls = [];
  const invoke = async (command, args) => {
    if (command === 'people_list') {
      peopleCalls += 1;
      return [
        person('company', 'maya', 'Maya Lin', 2000),
        person('company', 'leo', 'Leo Park', 1000),
      ];
    }
    if (command === 'messages_list') {
      messageCalls.push(args.personId);
      if (args.personId === 'leo') {
        leoCalls += 1;
        if (leoCalls === 1) throw new Error('simulated thread failure');
        return [message('company', 'leo', 'l1', 'leo thread recovered')];
      }
      return [message('company', 'maya', 'm1', 'maya thread')];
    }
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });
  await controller.setWorkspace('company');
  await flush();
  await controller.selectPerson('leo');
  let state = controller.getState();
  assert.equal(state.selectedId, 'leo');
  assert.equal(state.messageState.key, 'company:leo');
  assert.match(state.messageState.error, /simulated thread failure/);
  assert.equal(peopleCalls, 1);

  await controller.retryThreadMessages();
  state = controller.getState();
  assert.equal(peopleCalls, 1);
  assert.equal(state.selectedId, 'leo');
  assert.equal(state.messageState.key, 'company:leo');
  assert.equal(state.messageState.error, '');
  assert.deepEqual(state.messageState.items?.map((item) => item.body), ['leo thread recovered']);
  assert.deepEqual(messageCalls, ['maya', 'leo', 'leo']);
});

test('send state and drafts stay scoped across contact and workspace switches', async () => {
  const mayaSend = deferred();
  const peopleByWorkspace = {
    company: [
      person('company', 'maya', 'Maya Lin', 2000),
      person('company', 'leo', 'Leo Park', 1000),
    ],
    personal: [person('personal', 'lyra', 'LYRA', 1000)],
  };
  const messages = {
    'company:maya': [message('company', 'maya', 'm1', 'maya initial')],
    'company:leo': [message('company', 'leo', 'l1', 'leo initial')],
    'personal:lyra': [message('personal', 'lyra', 'y1', 'lyra initial')],
  };
  let sendSeq = 0;
  const invoke = async (command, args) => {
    if (command === 'people_list') return peopleByWorkspace[args.workspaceId] ?? [];
    if (command === 'messages_list') return messages[recordKey(args.workspaceId, args.personId)] ?? [];
    if (command === 'messages_send') {
      if (args.personId === 'maya') return mayaSend.promise;
      sendSeq += 1;
      return message(args.workspaceId, args.personId, `sent-${sendSeq}`, args.body, { createdAt: 2000 + sendSeq });
    }
    throw new Error('unexpected command ' + command);
  };
  const controller = createPeopleController({ invoke });
  await controller.setWorkspace('company');
  await flush();

  controller.updateDraft('hello maya');
  assert.equal(controller.getState().drafts['company:maya'], 'hello maya');
  const mayaSendPromise = controller.sendMessage();
  await flush();
  assert.deepEqual(controller.getState().sendStates['company:maya'], { sending: true, error: '' });
  assert.equal(controller.getState().drafts['company:maya'], 'hello maya');

  await controller.selectPerson('leo');
  await flush();
  assert.equal(controller.getState().selectedId, 'leo');
  assert.equal(controller.getState().messageState.key, 'company:leo');
  assert.equal(controller.getState().sendStates['company:leo'], undefined);
  controller.updateDraft('hello leo');
  await controller.sendMessage();
  let state = controller.getState();
  assert.equal(state.drafts['company:leo'], '');
  assert.deepEqual(state.messageState.items?.map((item) => item.body), ['leo initial', 'hello leo']);
  assert.equal(state.sendStates['company:leo'], undefined);
  assert.deepEqual(state.sendStates['company:maya'], { sending: true, error: '' });
  assert.equal(state.drafts['company:maya'], 'hello maya');

  await controller.setWorkspace('personal');
  await flush();
  state = controller.getState();
  assert.equal(state.selectedId, 'lyra');
  assert.equal(state.messageState.key, 'personal:lyra');
  assert.equal(state.sendStates['personal:lyra'], undefined);
  assert.equal(state.drafts['company:maya'], 'hello maya');
  controller.updateDraft('hello lyra');
  await controller.sendMessage();
  state = controller.getState();
  assert.equal(state.drafts['personal:lyra'], '');
  assert.deepEqual(state.messageState.items?.map((item) => item.body), ['lyra initial', 'hello lyra']);
  assert.deepEqual(state.sendStates['company:maya'], { sending: true, error: '' });

  mayaSend.reject(new Error('simulated relay outage'));
  await mayaSendPromise;
  state = controller.getState();
  assert.deepEqual(state.sendStates['company:maya'], { sending: false, error: 'Error: simulated relay outage' });
  assert.equal(state.drafts['company:maya'], 'hello maya');
  assert.equal(state.sendStates['personal:lyra'], undefined);
  assert.equal(state.sendStates['company:leo'], undefined);

  await controller.setWorkspace('company');
  await flush();
  assert.equal(controller.getState().selectedId, 'maya');
  assert.match(controller.getState().sendStates['company:maya']?.error ?? '', /simulated relay outage/);
  controller.updateDraft('edited maya');
  state = controller.getState();
  assert.equal(state.drafts['company:maya'], 'edited maya');
  assert.equal(state.sendStates['company:maya'], undefined);
  assert.equal(state.drafts['company:leo'], '');
  assert.equal(state.sendStates['company:leo'], undefined);
});
