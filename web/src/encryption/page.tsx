import { useEffect, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { api as siteAPI, RequestError, type Account, type Info } from '../api';
import { clearDrafts } from '../drafts';
import { DeviceChangedError, EncryptionAPI, EncryptionError, encryptionError, type Device, type OwnedDevice, type Peer, type Room, type TextMessage } from './api';
import { BackupPanel, MessageList } from './backup';
import { EncryptionClient, loadCrypto, lockAccount, type Comparison } from './crypto';
import './style.css';

type Session = {
  controller: AbortController; api: EncryptionAPI; tail: Promise<void>;
  release?: () => void; client?: EncryptionClient;
};

type RoomView = {
  id: string; messages: TextMessage[]; after: string; peers: Peer[];
  paired: boolean; comparison?: Comparison; pending: boolean; rejected?: boolean;
  clock?: {serverTime: number; startedAt: number; wallStartedAt: number};
};

function estimatedServerTime({serverTime, startedAt, wallStartedAt}: NonNullable<RoomView['clock']>) {
  // The request start gives a conservative deadline. Wall time also covers platforms whose monotonic clock pauses during sleep.
  return serverTime + Math.max(performance.now() - startedAt, Date.now() - wallStartedAt, 0);
}

function keepMessage(item: TextMessage, now: number) {
  return item.expiresAt === undefined || item.expiresAt > now;
}

function emptyRoom(id: string): RoomView {
  return {id, messages: [], after: '', peers: [], paired: false, pending: false};
}

function closeSession(session: Session) {
  if (session.controller.signal.aborted) return;
  session.controller.abort();
  void session.tail.then(() => {
    try { session.client?.close(); }
    finally { session.release?.(); }
  });
}

function serial(session: Session, operation: () => Promise<void>) {
  const result = session.tail.then(() => {
    session.controller.signal.throwIfAborted();
    return operation();
  });
  session.tail = result.catch(() => {});
  return result;
}

export default function EncryptedPage() {
  const [account, setAccount] = useState<Account>();
  const [problem, setProblem] = useState('');
  const [timedPreview, setTimedPreview] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    siteAPI<Account>('/me', 'GET', undefined, controller.signal)
      .then(setAccount)
      .catch(error => {
        if (!controller.signal.aborted) setProblem(error instanceof RequestError && error.status === 401
          ? '请先登录此实例的本地账号。' : encryptionError(error));
      });
    siteAPI<Info>('/info', 'GET', undefined, controller.signal).then(info => {
      if (!controller.signal.aborted) setTimedPreview(info.timedEncryptedChatPreview === true);
    }).catch(() => { /* An unavailable capability response leaves the timed option hidden. */ });
    const hide = () => { const root = document.getElementById('root'); if (root) root.hidden = true; };
    window.addEventListener('pagehide', hide);
    return () => { controller.abort(); window.removeEventListener('pagehide', hide); };
  }, []);
  return <main className="encrypted-page">
    <header className="encrypted-header">
      <div><small>RadishChat · {location.host}</small><h1>加密私聊</h1></div>
      <a href="/">返回普通会话</a>
    </header>
    <p className="encrypted-boundary">消息正文在设备上加密和解密。服务器保存密文，能看到参与账号、设备、公钥、投递时间、密文长度和备份版本。请信任提供此页面的实例与当前浏览器。普通会话另有隐私边界。<br />
      <a href="/assets/matrix-sdk-crypto-wasm-LICENSE.txt">Matrix 加密组件许可</a></p>
    {account ? <EncryptedWorkspace account={account} timedPreview={timedPreview} /> : <p role={problem ? 'alert' : 'status'} className="encrypted-section">
      {problem || '正在验证账号…'}
    </p>}
  </main>;
}

function EncryptedWorkspace({account, timedPreview}: {account: Account; timedPreview: boolean}) {
  const [session, setSession] = useState<Session>();
  const activeSession = useRef<Session | undefined>(undefined);
  const [device, setDevice] = useState<Device | null>();
  const [owned, setOwned] = useState<OwnedDevice[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [room, setRoom] = useState<RoomView>();
  const roomRef = useRef<RoomView | undefined>(undefined);
  const [showBackups, setShowBackups] = useState(false);
  const [input, setInput] = useState('');
  const [timed, setTimed] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [oldCount, setOldCount] = useState(0);
  const userAction = useRef(false);
  const background = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const clockGeneration = useRef(0);

  function showRoom(view?: RoomView) {
    if (view?.clock) {
      const now = estimatedServerTime(view.clock);
      view = {...view, messages: view.messages.filter(item => keepMessage(item, now))};
    }
    roomRef.current = view;
    setRoom(view);
  }

  function showError(err: unknown, current: Session) {
    if (current.controller.signal.aborted) return;
    if (err instanceof RequestError && err.status === 401 && err.message !== 'password-required') {
      showRoom();
      setEnding(true);
      closeSession(current);
      location.replace('/');
      return;
    }
    setError(encryptionError(err));
  }

  useEffect(() => {
    const controller = new AbortController();
    const current: Session = {controller, api: new EncryptionAPI(controller.signal), tail: Promise.resolve()};
    activeSession.current = current;
    void serial(current, async () => {
      current.release = await lockAccount(account.id, controller.signal);
      try { await loadCrypto(); }
      catch (err) { current.release(); current.release = undefined; throw err; }
      controller.signal.throwIfAborted();
      setSession(current);
      const currentDevice = await current.api.device();
      if (!controller.signal.aborted) setDevice(currentDevice);
      if (currentDevice) await openDevice(current, currentDevice);
    }).catch(err => showError(err, current));
    const sessionEnded = (event: StorageEvent) => {
      if (event.key !== 'radishchat-session-ended') return;
      setEnding(true); showRoom();
      closeSession(current);
      location.replace('/');
    };
    window.addEventListener('storage', sessionEnded);
    const pageHidden = () => closeSession(current);
    window.addEventListener('pagehide', pageHidden);
    return () => {
      window.removeEventListener('storage', sessionEnded);
      window.removeEventListener('pagehide', pageHidden);
      if (!controller.signal.aborted) closeSession(current);
      activeSession.current = undefined;
    };
  }, [account.id]);

  async function openDevice(current: Session, value: Device) {
    current.client = await EncryptionClient.open(current.api, value);
    current.controller.signal.throwIfAborted();
    setDevice(current.client.device);
    setOldCount(current.client.oldDeliveryCount);
  }

  async function refresh(current: Session) {
    const client = current.client;
    if (!client) {
      await requireAccount(current);
      return;
    }
    const live = await client.refreshDevice();
    setDevice(live);
    const [ownedDevices, list] = await Promise.all([current.api.get<OwnedDevice[]>('/devices'),
      live.state === 'active' ? current.api.get<Room[]>('/rooms') : Promise.resolve([])]);
    setOwned(ownedDevices);
    if (live.state !== 'active') return;
    setRooms(list);
    const view = roomRef.current;
    if (!view) return;
    if (!list.some(item => item.id === view.id)) return showRoom();
    const peers = await client.peers(view.id);
    const comparison = await client.comparison(view.id, peers);
    const peer = await client.pairedPeer(view.id);
    if (roomRef.current?.id !== view.id) return;
    if (!peer) {
      showRoom({...emptyRoom(view.id), peers, comparison, pending: client.pending(view.id), rejected: view.rejected});
      return;
    }
    const received = await client.syncInbox(view.id);
    const generation = clockGeneration.current;
    const startedAt = performance.now(), wallStartedAt = Date.now();
    const page = await client.history(view.id, view.after);
    const messages = await Promise.all(page.messages.map(item => client.readMessage(view.id, item)));
    const latest = roomRef.current;
    if (latest?.id !== view.id || latest.after !== view.after || current.controller.signal.aborted) return;
    const clock = typeof page.serverTime === 'number' && Number.isFinite(page.serverTime)
      && generation === clockGeneration.current && !document.hidden
      ? {serverTime: page.serverTime, startedAt, wallStartedAt} : undefined;
    const backfill = new Map(received.map(item => [item.id, item]));
    showRoom({id: view.id, peers, comparison, paired: true, pending: client.pending(view.id), rejected: latest.rejected, clock,
      after: page.messages.at(-1)?.id ?? view.after,
      messages: [...latest.messages.map(item => backfill.get(item.id) ?? item), ...messages]});
  }

  async function requireAccount(current: Session) {
    const signedIn = await siteAPI<Account>('/me', 'GET', undefined, current.controller.signal);
    if (signedIn.id !== account.id) throw new RequestError(401, '账号会话已变更');
  }

  function poll() {
    const current = activeSession.current;
    if (!current || current.controller.signal.aborted || background.current || userAction.current) return;
    background.current = true;
    void serial(current, () => refresh(current)).catch(err => {
      if (err instanceof DeviceChangedError) {
        setEnding(true); showRoom(); closeSession(current);
        setNotice(err.message);
        return;
      }
      showError(err, current);
    }).finally(() => { background.current = false; });
  }

  useEffect(() => {
    if (!session) return;
    const events = new EventSource('/api/v1/events');
    events.addEventListener('sync', poll);
    const timer = window.setInterval(() => { if (navigator.onLine) poll(); }, 3000);
    const recheckTime = () => {
      clockGeneration.current++;
      const view = roomRef.current;
      if (view?.clock) {
        const now = estimatedServerTime(view.clock);
        flushSync(() => showRoom({...view, clock: undefined, messages: view.messages.filter(item => keepMessage(item, now))}));
      }
      if (!document.hidden) poll();
    };
    document.addEventListener('visibilitychange', recheckTime);
    window.addEventListener('online', recheckTime);
    window.addEventListener('focus', recheckTime);
    return () => {
      events.close(); window.clearInterval(timer);
      document.removeEventListener('visibilitychange', recheckTime);
      window.removeEventListener('online', recheckTime);
      window.removeEventListener('focus', recheckTime);
    };
  }, [session]);

  useEffect(() => {
    if (!room?.clock) return;
    let deadline = Infinity;
    for (const item of room.messages) {
      if (item.expiresAt !== undefined) deadline = Math.min(deadline, item.expiresAt);
    }
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => showRoom(roomRef.current), Math.max(0, Math.ceil(deadline - estimatedServerTime(room.clock))));
    return () => window.clearTimeout(timer);
  }, [room]);

  useEffect(() => { if (room?.id) heading.current?.focus(); }, [room?.id]);

  function run(operation: (current: Session) => Promise<void>) {
    const current = activeSession.current;
    if (!session || !current || userAction.current || current.controller.signal.aborted) return;
    userAction.current = true;
    setBusy(true); setError(''); setNotice('');
    void serial(current, async () => {
      if (!current.client) await requireAccount(current);
      await operation(current);
    }).catch(err => showError(err, current)).finally(() => {
      userAction.current = false;
      if (!current.controller.signal.aborted) setBusy(false);
    });
  }

  function enroll(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const password = new FormData(form).get('enrollment-password');
    form.reset();
    run(async current => {
      const value = await current.api.change<Device>('/devices', 'POST', {password});
      setDevice(value);
      await openDevice(current, value);
      await refresh(current);
    });
  }

  function select(id: string) {
    if (roomRef.current?.id === id) {
      heading.current?.focus();
      return;
    }
    showRoom(emptyRoom(id));
    setInput('');
    setTimed(false);
    poll();
  }

  function deliveryState(id: string, pending: boolean, rejected = false) {
    const view = roomRef.current;
    if (view?.id === id) showRoom({...view, pending, rejected, paired: view.paired && !rejected});
  }

  async function send(current: Session, roomId: string, body?: string, timed = false) {
    const client = current.client!;
    if (body !== undefined) {
      await client.prepare(roomId, body, timed);
      setInput('');
      setTimed(false);
    }
    deliveryState(roomId, true);
    try { await client.sendPending(roomId); }
    catch (err) {
      if (err instanceof RequestError && (err.status === 409 || err.status === 403)) {
        deliveryState(roomId, true, true);
      }
      throw err;
    }
    deliveryState(roomId, false);
    await refresh(current);
  }

  async function logout() {
    setEnding(true); setShowBackups(false); setInput(''); showRoom(); setNotice('');
    const current = activeSession.current;
    if (current) closeSession(current);
    try {
      await siteAPI('/logout', 'POST');
      clearDrafts();
      try { localStorage.setItem('radishchat-session-ended', crypto.randomUUID()); } catch { /* Other tabs recheck their session. */ }
      location.replace('/');
    } catch (err) { setNotice(encryptionError(err)); }
  }

  if (ending) return <section className="encrypted-section stack">
    <p role="status">{notice || '加密视图已关闭。'}</p><a href="/encrypted">重新打开加密私聊</a>
  </section>;

  const client = session?.client;
  const chosen = rooms.find(item => item.id === room?.id);
  const local = device?.deviceId;
  const tooLong = Array.from(input).length > 8000;
  const visibleTime = room?.clock ? estimatedServerTime(room.clock) : Infinity;
  return <div className="encrypted-layout">
    <aside className="encrypted-section stack">
      <div className="encrypted-account"><strong>{account.displayName}</strong><button className="text-button" onClick={() => void logout()}>退出</button></div>
      {session && <button className="secondary" aria-expanded={showBackups} type="button" disabled={busy}
        onClick={() => setShowBackups(value => !value)}>{showBackups ? '关闭历史恢复' : '密钥备份与历史恢复'}</button>}
      {device === undefined && !error && <p role="status">正在打开浏览器加密存储…</p>}
      {session && device === null && <form className="stack" onSubmit={enroll}>
        <h2>登记此浏览器</h2>
        <label>本地账号密码<input name="enrollment-password" type="password" autoComplete="current-password" required maxLength={256} /></label>
        <button className="primary" disabled={busy}>登记设备</button>
        <small>全部设备遗失时，请联系维护者先完成账号恢复。</small>
      </form>}
      {device && <>
        <details className="device-details" open={device.state === 'pending' ? true : undefined}>
          <summary>设备管理</summary>
          <p>此设备 <code>{device.deviceId}</code></p>
          {device.fingerprint && <p>指纹 <code>{device.fingerprint}</code></p>}
          {device.state === 'pending' && <p>首次登记可直接启用。若还有其他有效设备，请在旧设备上核对并启用这个编号。</p>}
          {client && device.state === 'pending' && <button className="primary" type="button" disabled={busy} onClick={() => run(async current => {
            try { await current.api.change('/devices/' + local + '/activate', 'POST'); }
            catch (err) {
              if (err instanceof RequestError && err.message === 'device-ineligible') throw new EncryptionError('请让已启用设备批准这个编号。');
              throw err;
            }
            await refresh(current);
          })}>启用此设备</button>}
          {owned.filter(item => item.deviceId !== local).map(item => <div className="device-entry" key={item.deviceId}>
            <code>{item.deviceId}</code><small>{item.state === 'pending' ? '待启用' : '已启用'}</small>
            {item.state === 'pending' && <button className="secondary" type="button" disabled={busy} onClick={() => {
              if (window.confirm(`确认这是你的新设备？ ${item.deviceId}`)) run(async current => {
                await current.api.change('/devices/' + item.deviceId + '/activate', 'POST');
                await refresh(current);
              });
            }}>启用该设备</button>}
            <button className="text-button" type="button" disabled={busy} onClick={() => revoke(item.deviceId)}>撤销该设备</button>
          </div>)}
          <button className="text-button" type="button" disabled={busy} onClick={() => revoke(device.deviceId)}>撤销此设备</button>
        </details>
        {oldCount > 0 && <div className="stack">
          <p role="status">本浏览器还有 {oldCount} 条旧设备或旧代次的待发记录。请先核对恢复后的历史。</p>
          <button className="secondary" type="button" disabled={busy} onClick={() => {
            if (window.confirm('确认清除旧设备的待发记录？')) run(async () => {
              client?.discardOldDeliveries(); setOldCount(0);
            });
          }}>清除旧待发记录</button>
        </div>}
      </>}
      {client && device?.state === 'active' && <>
        <form className="stack" onSubmit={e => {
          e.preventDefault();
          const form = e.currentTarget;
          const username = new FormData(form).get('peer-username');
          run(async current => {
            const item = await current.api.change<Room>('/rooms/direct', 'POST', {username});
            setRooms(previous => previous.some(room => room.id === item.id) ? previous : [...previous, item]);
            form.reset(); select(item.id); await refresh(current);
          });
        }}>
          <label>对方用户名<input name="peer-username" autoComplete="off" required maxLength={32} /></label>
          <button className="primary" disabled={busy}>打开加密私聊</button>
        </form>
        <nav aria-label="加密私聊列表" className="encrypted-room-list">
          {rooms.map(item => <button className="room" key={item.id} aria-current={chosen?.id === item.id ? 'true' : undefined}
            type="button" disabled={busy} onClick={() => select(item.id)}>@{item.peerUsername}</button>)}
        </nav>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </aside>
    <div className="encrypted-content">
      {session && showBackups && <BackupPanel api={session.api} client={client} run={run} busy={busy} />}
      {room && chosen && client && <section className="encrypted-section stack" aria-labelledby="encrypted-room-heading">
        <h2 ref={heading} tabIndex={-1} id="encrypted-room-heading">与 @{chosen.peerUsername} 的加密私聊</h2>
        <p role="status">{room.paired ? '此设备已与对方设备确认。' : '双方需在各自的浏览器里打开此私聊并核对设备。'}</p>
        {room.comparison ? <div className="encrypted-comparison stack">
          {room.comparison.awaitingApproval ? <button className="secondary" type="button" disabled={busy} onClick={() => respond('accept')}>接受设备核对</button> :
            room.comparison.code ? <>
              <p>通过通话或当面核对下列三组数字。只有数字完全一致时才确认。</p>
              <p className="sas-code" aria-label="核对数字">{room.comparison.code}</p>
              {room.comparison.approved ? <p role="status">正在等待另一台设备完成核对。</p> :
                <button className="primary" type="button" disabled={busy} onClick={() => respond('match')}>数字一致，确认设备</button>}
            </> : <p role="status">正在等待对方设备。</p>}
          <button className="text-button" type="button" disabled={busy} onClick={() => respond('cancel')}>取消核对</button>
        </div> : !room.paired && <div className="stack">
          {room.peers.length === 0 && <p className="subtle">对方还没有已启用的设备。</p>}
          {room.peers.map(peer => <button className="secondary" key={peer.deviceId} type="button" disabled={busy} onClick={() => run(async current => {
            await client.startSas(room.id, peer); await refresh(current);
          })}>开始设备核对 <small>{peer.deviceId}</small></button>)}
        </div>}
        <MessageList messages={room.messages.filter(item => keepMessage(item, visibleTime))} label="实时加密消息" />
        {room.pending && <div className="stack">
          <p role="status">{room.rejected ? '服务端拒绝了这次发送。请核对当前设备后再决定如何处理。' : '这条消息仍在等待发送确认。'}</p>
          <div className="row">
            <button className="secondary" type="button" disabled={busy} onClick={() => run(current => send(current, room.id))}>原样重试待发消息</button>
            <button className="text-button" type="button" disabled={busy} onClick={() => {
              if (window.confirm('确认清除本地待发记录？服务端已经提交的消息仍保留。')) run(async current => {
                client.discardPending(room.id);
                deliveryState(room.id, false);
                await refresh(current);
              });
            }}>清除待发记录</button>
          </div>
        </div>}
        <form className="stack" onSubmit={e => {
          e.preventDefault();
          if (room.paired && !room.pending && input.trim() && !tooLong) run(current => send(current, room.id, input, timedPreview && timed));
        }}>
          <label>加密消息<textarea placeholder="输入消息" rows={3} value={input} disabled={busy || !room.paired || room.pending}
            maxLength={16000} aria-invalid={tooLong || undefined} onChange={e => setInput(e.currentTarget.value)} /></label>
          {tooLong && <p className="error" role="status">单条消息最多 8000 个字符。</p>}
          {timedPreview && <label className="encrypted-timed-option">
            <input type="checkbox" checked={timed} disabled={busy || !room.paired || room.pending}
              aria-describedby={timed ? 'encrypted-timed-description' : undefined} onChange={e => setTimed(e.currentTarget.checked)} />
            24 小时后到期
          </label>}
          {timedPreview && timed && <p className="subtle" id="encrypted-timed-description">发送后 24 小时到期，离线也会计时。到期后应用停止提供和显示正文，双方此前取得的副本仍可能保留。</p>}
          <button className="primary" disabled={!room.paired || busy || room.pending || tooLong || !input.trim()}>
            {timedPreview && timed ? '发送限时消息' : '加密发送'}
          </button>
        </form>
      </section>}
    </div>
  </div>;

  function respond(action: 'accept' | 'match' | 'cancel') {
    if (!room?.comparison || !client) return;
    const id = room.comparison.id;
    run(async current => { await client.respond(room.id, room.peers, id, action); await refresh(current); });
  }

  function revoke(id: string) {
    if (!window.confirm('撤销此设备的后续加密授权？')) return;
    run(async current => {
      await current.api.change('/devices/' + id, 'DELETE');
      if (id === local) {
        current.client?.close(); current.client = undefined;
        showRoom(); setRooms([]); setOwned([]); setDevice(null); setShowBackups(false); setInput('');
        setNotice('设备已撤销。');
      } else await refresh(current);
    });
  }
}
