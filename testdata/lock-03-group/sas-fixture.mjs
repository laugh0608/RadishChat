// Each browser keeps its SDK verification objects locally. The only relay is
// the test server's invitation-scoped event queue.
export function groupSas(sdk, {machine, sync, ack}, ids, submit) {
  const {DeviceId, RequestType, UserId, VerificationMethod, VerificationRequestPhase} = sdk;
  const methods = [VerificationMethod.SasV1], flows = new Map(), cursors = new Map();
  return async ({invite, device, flow, action, compared}) => {
    const peer = new UserId(ids[device]);
    const target = () => machine.getDevice(new UserId(ids[device]), new DeviceId(device), 0);
    async function post(item) {
      if (item?.type !== RequestType.ToDevice || !item.event_type.startsWith('m.key.verification.')) return;
      const {messages} = JSON.parse(item.body);
      const content = messages[ids[device]]?.[device];
      if (content?.transaction_id !== flow) return;
      if (Object.keys(messages).length !== 1 || Object.keys(messages[ids[device]]).length !== 1)
        throw new Error('SAS event was not directed to one peer');
      try {
        await submit({op:'event', invite, device, flow, type:item.event_type, content});
      } catch (error) {
        throw new Error([action, item.event_type, content.code, error.message].join(' '));
      }
      await ack(item);
    }
    async function flush(items = []) {
      for (const item of items) await post(item);
      for (const item of await machine.outgoingRequests()) await post(item);
    }
    if (action === 'request') {
      const [request, outgoing] = (await target()).requestVerification(methods);
      flow = request.flowId;
      flows.set(flow, request);
      await flush([outgoing]);
      return flow;
    }
    if (action === 'pull') {
      const {events, after} = await submit({op:'poll', invite, device, flow, after:cursors.get(flow) ?? 0});
      await sync(events);
      await flush();
      cursors.set(flow, after);
      return events.length;
    }
    const request = flows.get(flow) ?? machine.getVerificationRequest(peer, flow);
    if (!request) throw new Error('SAS request unavailable');
    flows.set(flow, request);
    const sas = request.getVerification();
    const phase = VerificationRequestPhase[request.phase()];
    const code = Array.from(sas?.decimals() ?? []);
    switch (action) {
      case 'state': return {phase, code, confirmed:sas?.haveWeConfirmed() ?? false};
      case 'ready': return flush([request.acceptWithMethods(methods)]);
      case 'start': return flush([(await request.startSas())?.[1]]);
      case 'accept': return flush([sas.accept()]);
      case 'cancel': return flush([request.cancel()]);
      case 'compare':
        if (code.length !== 3) throw new Error('missing SAS digits');
        return flush(code.join() === compared.join() ? await sas.confirm() : [sas.cancelWithCode('m.mismatched_sas')]);
      case 'confirm': {
        const other = await target();
        if (phase !== 'Done' || !other?.isVerified()) throw new Error('SAS incomplete or unverified device');
        return submit({op:'confirm', invite, device, flow, fingerprint:other.ed25519Key.toBase64()});
      }
      default: throw new Error('unknown verification step');
    }
  };
}
