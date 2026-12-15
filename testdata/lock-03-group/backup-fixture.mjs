import {groupSas} from './sas-fixture.mjs';

// The private room and group share the same live SDK store, but neither SAS
// exchange grants the other room's permissions.
export function backupFixture(sdk, ids, current, checked, claim) {
  const {BackupDecryptionKey, DecryptionSettings, DeviceId, OlmMachine, RoomId, TrustRequirement, UserId} = sdk;
  const root = '/api/v1/encryption', backups = root + '/backups';
  const roomPath = room => '/rooms/' + encodeURIComponent(room);
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const memoryStore = user => OlmMachine.initialize(new UserId(user), new DeviceId(crypto.randomUUID()));
  let directSas;

  // Use the actual direct-room verification transport with the same SDK steps
  // as the scoped group fixture. The server requires independent confirmations.
  function privateVerification(room, input) {
    const path = root + roomPath(room) + '/verification';
    directSas ??= groupSas(sdk, current(), ids, ({op, after, type, content, flow, device, fingerprint}) => {
      if (op === 'poll') return checked(path + '/events?after=' + after);
      if (op === 'event') return checked(path + '/events', 'POST', {deviceId:device, type, content}, 204);
      if (op === 'confirm') return checked(path + '/' + encodeURIComponent(flow) + '/confirm', 'POST',
        {deviceId:device, fingerprint});
      throw new Error('unknown verification operation');
    });
    return directSas(input);
  }

  async function sendPrivate(room, text, timed) {
    const path = root + roomPath(room);
    const {device, peers} = await checked(path + '/devices');
    check(peers.length === 1 && peers[0].deviceId === 'B1', 'unexpected direct peer');
    const client = current();
    await client.rotate(room);
    const {ciphertext, grants} = await client.prepare(room, ['B1'], text,
      id => id === 'B1' ? claim(id, false, room) : null);
    const envelopes = grants.flatMap(grant => grant.envelopes);
    check(envelopes.length === 1 && envelopes[0].target === 'B1', 'wrong direct recipient');
    const receipt = await checked(path + '/messages', 'POST', {epoch:device.epoch, requestId:crypto.randomUUID(),
      senderVersion:device.version, peerVersion:peers[0].version, timed, ciphertext, envelopes}, 201);
    check(!!receipt.expiresAt === timed, 'incorrect direct expiration');
    for (const grant of grants) await client.ack(grant);
    return receipt.id;
  }

  async function receivePrivate(room, id, text) {
    const client = current(), {epoch} = await checked(root + '/device');
    const path = root + roomPath(room), query = '?epoch=' + epoch;
    const {batchToken, events} = await checked(path + '/envelopes' + query);
    check(batchToken && events.length === 1 && events[0].messageId === id, 'wrong direct delivery');
    const {type, sender, content} = events[0];
    await client.sync([{type, sender, content}]);
    const message = await checked(path + '/messages/' + encodeURIComponent(id) + query);
    check(await client.read({room, id, sender:message.deviceId, ciphertext:message.ciphertext}) === text,
      'direct decryption failed');
    await checked(path + '/envelopes/ack', 'POST', {epoch, batchToken}, 204);
    return message;
  }

  // Negative control only. The unfiltered SDK batch must fail as a whole.
  // Never acknowledge a subset against the live request ID.
  async function mixedControl(room, group, timedSession) {
    const {machine} = current(), {epoch} = await checked(root + '/device');
    const secret = BackupDecryptionKey.createRandomKey();
    try {
      const {algorithm, publicKeyBase64} = secret.megolmV1PublicKey;
      const auth = {public_key:publicKeyBase64};
      auth.signatures = JSON.parse((await machine.sign(JSON.stringify(auth))).asJSON());
      const {version} = await checked(backups, 'POST', {epoch, algorithm, auth_data:auth}, 201);
      await machine.enableBackupV1(publicKeyBase64, version);
      try {
        const raw = await machine.backupRoomKeys();
        check(raw, 'mixed backup absent');
        const {rooms} = JSON.parse(raw.body);
        const direct = rooms[room]?.sessions, timed = direct?.[timedSession];
        check(Object.keys(rooms).length === 2 && Object.keys(rooms[group]?.sessions ?? {}).length === 1 &&
          timed && Object.keys(direct).length === 2, 'expected a group, timed and ordinary key');
        const path = backups + '/' + version + '/keys?epoch=' + epoch;
        await checked(path, 'PUT', raw.body, 404);
        check(!(await checked(backups + '/' + version + '/rooms')).rooms.length, 'partial mixed write');
        const result = await checked(path, 'PUT', {rooms:{[room]:{sessions:{[timedSession]:timed}}}});
        check(result.count === 0 && result.etag === '0', 'timed-only control persisted a key');
        const counts = await machine.roomKeyCounts();
        check(counts.total === 3 && counts.backedUp === 0, 'partial live acknowledgement');
        return {version, recovery:secret.toBase64()};
      } finally {
        await machine.disableBackup();
      }
    } finally {
      secret.free();
    }
  }

  // Limit this experiment to one fully enumerated private room. Select keys
  // by both room and session from the server's non-expiring message history.
  // Plain exported material stays inside this page. Only the disposable SDK
  // instance has a backup queue and receives complete upload acknowledgements.
  async function backupPrivate(room, version) {
    const {machine} = current(), {epoch, userId} = await checked(root + '/device');
    const info = (await checked(backups)).find(item => item.version === version && item.writable);
    const rooms = await checked(root + '/rooms');
    check(info && rooms.length === 1 && rooms[0].kind === 'encrypted-direct' && rooms[0].id === room,
      'incomplete private scope');
    const history = await checked(root + roomPath(room) + '/messages?epoch=' + epoch);
    check(!history.more, 'partial history cannot authorize backup');
    const allowed = new Set(history.messages.filter(item => !item.expiresAt).map(item => item.ciphertext.session_id));
    const expectedCount = allowed.size;
    const base = backups + '/' + version;
    const existing = await checked(base + '/rooms');
    check(!existing.next && existing.rooms.every(item => item.id === room), 'unexpected saved room');
    if (existing.rooms.length) {
      const saved = await checked(base + roomPath(room) + '/keys');
      check(!saved.next, 'partial saved inventory');
      for (const id of Object.keys(saved.sessions)) check(allowed.delete(id), 'unapproved saved session');
    }
    if (!allowed.size) return {uploaded:0};
    const writer = await memoryStore(userId);
    try {
      const imported = await writer.importExportedRoomKeys(await machine.exportRoomKeys(
        key => key.roomId.toString() === room && allowed.has(key.sessionId)), () => {});
      check(imported.importedCount === allowed.size, 'some eligible private keys are missing');
      await writer.enableBackupV1(info.auth_data.public_key, version);
      const outgoing = await writer.backupRoomKeys();
      check(outgoing, 'no selected backup');
      const packet = JSON.parse(outgoing.body).rooms;
      const keys = Object.keys(packet[room]?.sessions ?? {});
      check(Object.keys(packet).length === 1 && keys.length === allowed.size && keys.every(id => allowed.has(id)),
        'refusing a mixed or partial backup');
      const path = base + '/keys?epoch=' + epoch;
      let saved, retried = false;
      try {
        saved = await checked(path, 'PUT', outgoing.body);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        // One transport retry of this exact SDK request, never a new export.
        retried = true;
        saved = await checked(path, 'PUT', outgoing.body);
      }
      check(saved.count === expectedCount, 'partial backup receipt');
      await writer.markRequestAsSent(outgoing.id, outgoing.type, JSON.stringify(saved));
      check(!(await writer.backupRoomKeys()) && (await writer.roomKeyCounts()).backedUp === allowed.size,
        'isolated SDK upload did not settle');
      check((await machine.roomKeyCounts()).backedUp === 0, 'live mixed request was acknowledged');
      return {uploaded:keys.length, count:saved.count, etag:saved.etag, retried};
    } finally {
      writer.close();
    }
  }

  async function recover(room, version, recovery, excluded) {
    await sdk.initAsync();
    const info = (await checked(backups)).find(item => item.version === version);
    check(info && info.writable === false, 'restored backup must be read-only');
    const secret = recovery ? BackupDecryptionKey.fromBase64(recovery) : BackupDecryptionKey.createRandomKey();
    try {
      if (secret.megolmV1PublicKey.publicKeyBase64 !== info.auth_data.public_key) return {wrongKey:true};
      const base = backups + '/' + version, path = base + roomPath(room);
      const {rooms, next} = await checked(base + '/rooms');
      check(!next && rooms.length === 1 && rooms[0].id === room, 'unexpected restored room list');
      const keys = await checked(path + '/keys');
      check(!keys.next && Object.keys(keys.sessions).length === 2, 'unexpected restored session count');
      const sessions = new Map();
      for (const [id, {session_data:data}] of Object.entries(keys.sessions)) {
        const clear = JSON.parse(secret.decryptV1(data.ephemeral, data.mac, data.ciphertext));
        sessions.set(id, {...clear, room_id:room, session_id:id});
      }
      const reader = await memoryStore(info.userId);
      try {
        const result = await reader.importBackedUpRoomKeys(new Map([[new RoomId(room), sessions]]), () => {}, version);
        const read = async (roomId, message) => {
          const event = {type:'m.room.encrypted', sender:message.sender, event_id:message.id,
            origin_server_ts:message.sentAt, content:message.ciphertext};
          const decoded = await reader.decryptRoomEvent(JSON.stringify(event), new RoomId(roomId),
            new DecryptionSettings(TrustRequirement.Untrusted));
          return JSON.parse(decoded.event).content.body;
        };
        const page = await checked(path + '/messages');
        check(!page.more && page.messages.every(m => !m.expiresAt), 'timed or incomplete history');
        const texts = [];
        for (const message of page.messages) texts.push(await read(room, message));
        for (const item of excluded) {
          try {
            await read(item.room, item.message);
            throw new Error('excluded ciphertext was readable using the backup');
          } catch (error) {
            if (error.code !== sdk.DecryptionErrorCode.MissingRoomKey) throw error;
          }
        }
        return {imported:result.importedCount, texts};
      } finally {
        reader.close();
      }
    } finally {
      secret.free();
    }
  }

  return {privateVerification, sendPrivate, receivePrivate, mixedControl, backupPrivate, recover};
}
