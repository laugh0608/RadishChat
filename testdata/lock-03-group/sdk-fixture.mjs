// The in-memory directory and one-time key pool belong to the synthetic fixture.
export const ids = {
  A1: '@alice:probe.invalid',
  B1: '@bob:probe.invalid',
  B2: '@bob:probe.invalid',
  C1: '@carol:probe.invalid',
};
export const matrixRoom = '!lock03:probe.invalid';

export function createSDK(sdk, directory, takeKey) {
  const {
    CollectStrategy, DecryptionSettings, DeviceId, DeviceLists, EncryptionAlgorithm,
    EncryptionSettings, LocalTrust, OlmMachine, RequestType, RoomId, TrustRequirement, UserId,
  } = sdk;

  return async function open(id, store) {
    const machine = await OlmMachine.initialize(new UserId(ids[id]), new DeviceId(id), store,
      store ? 'synthetic-lock03-fixture' : undefined);
    machine.roomKeyRequestsEnabled = false;
    machine.roomKeyForwardingEnabled = false;
    let keyCount = 0;
    const userIds = devices => [...new Set(devices.map(device => ids[device]))];
    const sync = (events, changed = []) => machine.receiveSyncChanges(JSON.stringify(events),
      new DeviceLists(changed.map(user => new UserId(user)), []), new Map([['signed_curve25519', keyCount]]));
    const ack = (request, body = {}) => machine.markRequestAsSent(request.id, request.type, JSON.stringify(body));

    async function upload(publish) {
      const request = (await machine.outgoingRequests()).find(item => item.type === RequestType.KeysUpload);
      if (!request) throw new Error('fixture device has no initial key upload');
      const keys = JSON.parse(request.body);
      keyCount = Object.keys(keys.one_time_keys).length;
      const response = publish ? await publish(keys) : {one_time_key_counts: {signed_curve25519: keyCount}};
      keyCount = response.one_time_key_counts.signed_curve25519;
      await ack(request, response);
      return keys;
    }

    async function track(devices) {
      const users = userIds(devices);
      await machine.updateTrackedUsers(users.map(user => new UserId(user)));
      await sync([], users);
      for (const query of (await machine.outgoingRequests()).filter(item => item.type === RequestType.KeysQuery)) {
        const requested = Object.keys(JSON.parse(query.body).device_keys);
        await ack(query, {device_keys: await directory(requested), failures: {}});
      }
    }

    async function verify(devices) {
      await track(devices);
      const keys = await directory(userIds(devices));
      for (const target of devices) {
        const peer = await machine.getDevice(new UserId(ids[target]), new DeviceId(target), 0);
        const fingerprint = keys[ids[target]][target].keys['ed25519:' + target];
        if (!peer || peer.ed25519Key.toBase64() !== fingerprint) throw new Error('fixture device key mismatch');
        // The fixture preloads trust. It does not implement a group SAS flow.
        await peer.setLocalTrust(LocalTrust.Verified);
      }
    }

    async function establish(devices, take = takeKey) {
      const requested = [], claimed = [];
      const users = userIds(devices);
      const claim = await machine.getMissingSessions(users.map(user => new UserId(user)));
      if (claim) {
        const oneTimeKeys = {};
        for (const [user, targets] of Object.entries(JSON.parse(claim.body).one_time_keys)) {
          for (const device of Object.keys(targets)) {
            if (user !== ids[device] || targets[device] !== 'signed_curve25519') throw new Error('bad claim target');
            requested.push(device);
            const entry = await take(device, devices);
            if (entry === null) continue; // Deliberately omit a non-member from the response.
            const [key, value] = entry;
            (oneTimeKeys[user] ??= {})[device] = {[key]: value};
            claimed.push(device);
          }
        }
        await ack(claim, {one_time_keys: oneTimeKeys, failures: {}});
      }
      return {requested: requested.sort(), claimed: claimed.sort()};
    }

    async function prepare(room, devices, body, take) {
      const claims = await establish(devices, take);
      const users = userIds(devices);
      const settings = new EncryptionSettings();
      settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
      settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
      const requests = await machine.shareRoomKey(new RoomId(room), users.map(user => new UserId(user)), settings);
      const grants = requests.filter(request => request.event_type === 'm.room.encrypted').map(request => {
        const {messages} = JSON.parse(request.body);
        return {
          id: request.id, type: request.type,
          envelopes: Object.entries(messages).flatMap(([user, targets]) => Object.entries(targets).map(([target, payload]) => {
            if (ids[target] !== user) throw new Error('SDK recipient account mismatch');
            return {target, payload};
          })),
        };
      });
      const ciphertext = JSON.parse(await machine.encryptRoomEvent(new RoomId(room), 'm.room.message',
        JSON.stringify({msgtype: 'm.text', body})));
      return {ciphertext, grants, claims};
    }

    async function receive(delivery) {
      await sync([{type: 'm.room.encrypted', sender: ids[delivery.sender], content: delivery.payload}]);
    }

    async function read(delivery) {
      const event = {type: 'm.room.encrypted', sender: ids[delivery.sender],
        event_id: '$lock03-' + delivery.id, origin_server_ts: 0, content: delivery.ciphertext};
      try {
        const decoded = await machine.decryptRoomEvent(JSON.stringify(event), new RoomId(delivery.room),
          new DecryptionSettings(TrustRequirement.Untrusted));
        return JSON.parse(decoded.event).content.body;
      } catch (error) {
        if (error.code === sdk.DecryptionErrorCode.MissingRoomKey) return null;
        throw error;
      }
    }

    async function outgoingShares() {
      return (await machine.outgoingRequests()).filter(request => request.event_type === 'm.room.encrypted').length;
    }

    return {upload, verify, establish, prepare, receive, read, ack, outgoingShares, track, machine, sync,
      rotate: room => machine.invalidateGroupSession(new RoomId(room)), close: () => machine.close()};
  };
}
