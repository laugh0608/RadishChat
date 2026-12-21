import { lazy, StrictMode, Suspense, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { accountRooms, api, errorText, openServer, RequestError, type Account, type Info, type Message, type Page, type Room } from './api';
import { BotManager, GroupBots } from './bots';
import { MessageReport } from './report';
import { clearDrafts, draftKey, readDraft, retainDrafts, saveDraft, type Draft } from './drafts';
import './style.css';

const authErrors: Record<string, string> = {
  invalid: 'Radish 登录未能验证，请重新发起。', cancelled: 'Radish 登录已取消。',
  unavailable: 'Radish 登录暂不可用。', closed: '此服务器未开放新账号注册。',
};
const formatter = new Intl.DateTimeFormat('zh-CN', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'});
const maxMarkdownCodePoints = 8000;
const newMessageTitle = '有新消息 · RadishChat';
const first = (name: string) => Array.from(name)[0]?.toUpperCase() || '·';

function Brand() {
  return <div className="brand"><span aria-hidden="true" className="brand-mark">
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 5h14v10H9l-4 4V5Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round"/><path d="M9 10h6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"/></svg>
  </span><span>RadishChat <small>萝卜聊天</small></span></div>;
}

function ServerPicker() {
  const [shown, setShown] = useState(false);
  const [error, setError] = useState('');
  return <div className="server-picker">
    <button type="button" className="text-button" aria-expanded={shown} onClick={() => setShown(!shown)}>切换服务器</button>
    {shown && <form className="server-form" onSubmit={(e) => {
      e.preventDefault(); setError('');
      try { openServer(String(new FormData(e.currentTarget).get('server') || '')); }
      catch (err) { setError((err as Error).message); }
    }}>
      <label>服务器地址<input name="server" autoComplete="url" placeholder="https://chat.example.com" required /></label>
      <button className="primary">打开</button>
      {error && <span role="alert" className="error">{error}</span>}
    </form>}
  </div>;
}

const accessCopy = {
  login: {heading: '登录聊天', detail: '使用当前服务器的账号继续。', submit: '登录'},
  register: {heading: '创建本地账号', detail: '账号只属于当前服务器。', submit: '注册并登录'},
  recover: {heading: '重置本地密码', detail: '向当前服务器的维护者获取一次性恢复码。', submit: '重置密码'},
};

function Access({info, onLogin, onInfo}: {info: Info; onLogin: (a: Account) => void; onInfo: (info: Info) => void}) {
  const [mode, setMode] = useState<keyof typeof accessCopy>('login');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState(() => {
    const key = new URLSearchParams(window.location.search).get('login');
    return key && Object.hasOwn(authErrors, key) ? authErrors[key] : '';
  });
  const register = mode === 'register';
  const recover = mode === 'recover';
  const copy = accessCopy[mode];
  useEffect(() => { if (window.location.search) window.history.replaceState({}, '', '/'); }, []);
  function showMode(next: typeof mode) {
    setMode(next);
    setError('');
    setNotice('');
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const values = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true); setError(''); setNotice('');
    try {
      if (recover) {
        await api<void>('/auth/local/recover', 'POST', {
          ...values,
          recoveryCode: String(values.recoveryCode ?? '').trim(),
        });
        setMode('login');
        setNotice('密码已重置，请使用新密码登录。');
      } else {
        onLogin(await api<Account>(register ? '/register' : '/login', 'POST', values));
      }
    }
    catch (err) {
      setError(errorText(err));
      if (register && err instanceof RequestError && err.status === 403) {
        const current = await api<Info>('/info').catch(() => null);
        if (current) {
          onInfo(current);
          if (!current.registration) setMode('login');
        }
      }
    }
    finally { setBusy(false); }
  }
  async function radishLogin() {
    setBusy(true); setError(''); setNotice('');
    try {
      const {authorizationUrl} = await api<{authorizationUrl: string}>('/auth/radish/start', 'POST');
      window.location.assign(authorizationUrl);
    } catch (err) {setError(errorText(err)); setBusy(false);}
  }
  return <main className="access">
    <header><Brand /></header>
    <div className="access-body">
      <div className="intro">
        <span className="eyebrow">私聊 · 群组 · Markdown</span>
        <h1>把对话留在<br />自己的服务器。</h1>
        <p>和朋友聊几句，给项目建个群。用 Markdown 写清楚代码、列表和那些值得留住的细节。</p>
        <div className="server-name"><span className="dot"/> 当前服务器 <strong>{window.location.host}</strong></div>
        <ServerPicker />
      </div>
      <section className="card access-card" aria-label="账号">
        <h2>{copy.heading}</h2>
        <p className="subtle">{copy.detail}</p>
        {notice && <p role="status">{notice}</p>}
        <form className="stack" key={mode} onSubmit={submit}>
          <label>用户名<input name="username" autoComplete="username" required maxLength={32} placeholder="例如 radish_dev" /></label>
          {register && <label>昵称 <small>可选</small><input name="displayName" autoComplete="nickname" maxLength={48} placeholder="别人看到的名字" /></label>}
          {recover && <label>恢复码<input name="recoveryCode" type="password" autoComplete="off" required /></label>}
          <label>{recover ? '新密码' : '密码'}<input name={recover ? 'newPassword' : 'password'} type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'login' ? undefined : 10}
            required placeholder={mode === 'login' ? '输入密码' : '至少 10 个字符'} /></label>
          {register && info.registrationInviteRequired && <label>邀请码<input name="inviteCode" type="password" autoComplete="off" maxLength={48} required /></label>}
          <button className="primary" aria-disabled={busy}>{copy.submit}</button>
        </form>
        {info.radishLogin && !recover && <button className="secondary full" disabled={busy} type="button" onClick={radishLogin}>使用 Radish 账号登录</button>}
        {error && <p role="alert" className="error">{error}</p>}
        <div className="row">
          {mode === 'login' ? <>
            <button className="text-button" type="button" disabled={busy} onClick={() => showMode('recover')}>忘记密码？</button>
            {info.registration && <button className="text-button" type="button" disabled={busy} onClick={() => showMode('register')}>没有账号？在此服务器注册</button>}
          </> : <button className="text-button" type="button" disabled={busy} onClick={() => showMode('login')}>返回登录</button>}
        </div>
      </section>
    </div>
  </main>;
}

function renderURL(url: string, key: string) {
  if (key !== 'href') return '';
  try { return ['https:', 'http:'].includes(new URL(url).protocol) ? url : ''; }
  catch { return ''; }
}
function MessageBody({body}: {body: string}) {
  return <Markdown skipHtml remarkPlugins={[remarkGfm]} urlTransform={renderURL} components={{
    a: ({href, children}) => href ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>,
    img: ({alt}) => <span>{alt ? `[图片：${alt}]` : '[图片]'}</span>,
  }}>{body}</Markdown>;
}

function NewRoom({kind, onCancel, onOpen}: {kind: Room['kind']; onCancel: () => void; onOpen: (id: number) => void}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{message: string; usernameInvalid: boolean}>();
  const usernameInput = useRef<HTMLInputElement>(null);
  return <form className="new-room stack" onSubmit={async (e) => {
    e.preventDefault();
    if (busy) return;
    const values = new FormData(e.currentTarget);
    setBusy(true);setError(undefined);
    try {
      const {id} = await api<{id: number}>(`/rooms/${kind}`, 'POST', kind === 'direct' ? {username: values.get('username')} :
        {name: values.get('name'), usernames: String(values.get('usernames') ?? '').split(/[\s,，、]+/).filter(Boolean)});
      onOpen(id);
    } catch (err) {
      const usernameInvalid = kind === 'direct' && err instanceof RequestError && (err.status === 400 || err.status === 404);
      if (!usernameInvalid || usernameInput.current?.value === values.get('username')) {
        setError({message: errorText(err), usernameInvalid});
      }
    } finally {setBusy(false);}
  }}>
    {kind === 'direct' ? <label>对方用户名<input autoFocus ref={usernameInput} name="username" required maxLength={32} placeholder="完整用户名"
      aria-invalid={error?.usernameInvalid || undefined} aria-errormessage={error?.usernameInvalid ? 'new-room-error' : undefined}
      onChange={() => {if (error?.usernameInvalid) setError(undefined);}} /></label> :
      <><label>群名称<input autoFocus name="name" required maxLength={64} /></label>
      <label>初始成员 <small>可选</small><input name="usernames" placeholder="用户名，用逗号隔开" /></label></>}
    <div className="row"><button className="primary" aria-disabled={busy}>{kind === 'direct' ? '打开私聊' : '创建群组'}</button><button type="button" className="secondary" disabled={busy} onClick={onCancel}>取消</button></div>
    {error && <span id="new-room-error" className="error" role="alert">{error.message}</span>}
  </form>;
}

function Members({room, me, version, getRoomSignal, onChange, onAccessLost}: {
  room: Room; me: Account; version: number; getRoomSignal: () => AbortSignal | undefined; onChange: () => void; onAccessLost: () => void;
}) {
  const [members, setMembers] = useState<Account[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canEdit = room.ownerId === me.id;
  useEffect(() => {
    const controller = new AbortController();
    const signal = getRoomSignal();
    api<Account[]>(`/rooms/${room.id}/members`, 'GET', undefined, controller.signal, room.membershipId)
      .then(result => { if (!controller.signal.aborted && !signal?.aborted) setMembers(result); })
      .catch(err => {
        if (controller.signal.aborted || signal?.aborted) return;
        if (err instanceof RequestError && err.status === 404) onAccessLost();
        else setError(errorText(err));
      });
    return () => controller.abort();
  }, [room.id, room.membershipId, version]);
  async function change(path: string, method: string, data?: unknown, didChange = onChange) {
    const signal = getRoomSignal();
    setBusy(true);setError('');
    try {
      await api(path, method, data, signal, room.membershipId);
      if (signal?.aborted) return false;
      didChange();
      return true;
    } catch (err) {
      if (!signal?.aborted) {
        if (err instanceof RequestError && err.status === 404) onChange();
        setError(errorText(err));
      }
      return false;
    } finally { if (!signal?.aborted) setBusy(false); }
  }
  return <aside className="members" aria-label="群成员">
    <ul>{members.map((m) => <li key={m.id}><span><strong>{m.displayName}</strong><small>@{m.username}{room.ownerId === m.id && ' · 群主'}</small></span>
      {canEdit && m.id !== me.id && <button type="button" className="text-button" disabled={busy} aria-label={`移除 ${m.displayName}`} onClick={() => void change(`/rooms/${room.id}/members/${m.id}`, 'DELETE')}>移除</button>}</li>)}</ul>
    {canEdit && <form className="stack" onSubmit={async (e) => {
      e.preventDefault();const form = e.currentTarget;
      if (await change(`/rooms/${room.id}/members`, 'POST', {username: new FormData(form).get('member')})) form.reset();
    }}><label>添加成员<input name="member" placeholder="完整用户名" required maxLength={32} /></label><button className="secondary" disabled={busy}>添加</button></form>}
    {!canEdit && <button type="button" className="secondary" disabled={busy} onClick={() => void change(`/rooms/${room.id}/leave`, 'POST', undefined, onAccessLost)}>退出群组</button>}
    {error && <p role="alert" className="error">{error}</p>}
  </aside>;
}

function Conversation({me, room, version, checking, roomNotice, headingRef, onChange, onBack, onAccessLost}: {
  checking: boolean; roomNotice?: string;
  me: Account; room: Room; version: number; headingRef: Ref<HTMLHeadingElement>; onChange: () => void; onBack: () => void; onAccessLost: () => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [earlier, setEarlier] = useState(false);
  const [panel, setPanel] = useState<'members' | 'bots'>();
  const seenBotInstallations = useRef(new Map<string, string>());
  const [preview, setPreview] = useState(false);
  const storageKey = draftKey(me.id, room);
  const [draft, setDraft] = useState(() => readDraft(storageKey));
  const [draftRestored, setDraftRestored] = useState(Boolean(draft.text));
  const {text} = draft;
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [sendError, setSendError] = useState('');
  const tooLong = Array.from(text).length > maxMarkdownCodePoints;
  const composerError = tooLong ? '消息最多 8,000 个字符' : sendError;
  const showRestoredHint = draftRestored && !composerError;
  const feed = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const previewToggle = useRef<HTMLButtonElement>(null);
  // null 表示尚未读取，0 表示已经确认没有可见消息。
  const newest = useRef<number | null>(null);
  const oldest = useRef<number | null>(null);
  const paging = useRef<{controller: AbortController; refresh: () => Promise<void>} | null>(null);
  const pinBottom = useRef(true);
  const preserve = useRef(0);

  function updateDraft(next: Draft) {
    setDraftRestored(false);
    setDraft(next);
    saveDraft(storageKey, next);
  }

  function merge(next: Message[]) {
    if (next.length === 0) return;
    setMessages((current) => Array.from(new Map([...current, ...next].map(m => [m.id, m])).values()).sort((a,b) => a.id - b.id));
  }

  function showReadError(err: unknown) {
    if (err instanceof RequestError && err.status === 404) {
      loseAccess();
    } else setNotice(errorText(err));
  }

  function loseAccess() {
    paging.current?.controller.abort();
    onAccessLost();
  }

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    const path = `/rooms/${room.id}/messages`;
    const originalTitle = document.title;
    let running = false;
    let pending = false;

    function restoreTitle() {
      if (document.title === newMessageTitle) document.title = originalTitle;
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) restoreTitle();
    }, {signal});

    async function readForward() {
      try {
        let moreAhead = false;
        do {
          const after = newest.current;
          const result = await api<Page>(after === null ? path : `${path}?after=${after}`, 'GET', undefined, signal, room.membershipId);
          if (signal.aborted) return;
          if (after === null) {
            oldest.current = result.messages[0]?.id ?? null;
            setMore(result.more);
          } else if (document.hidden && document.title !== newMessageTitle && result.messages.some(m => m.author.id !== me.id)) {
            document.title = newMessageTitle;
          }
          newest.current = result.messages.at(-1)?.id ?? after ?? 0;
          merge(result.messages);
          setLoaded(true);
          setNotice('');
          moreAhead = after !== null && result.more && result.messages.length > 0;
        } while (moreAhead);
      } catch (err) {
        if (!signal.aborted) showReadError(err);
      }
    }

    async function refresh() {
      pending = true;
      if (running) return;
      running = true;
      try {
        while (pending && !signal.aborted) {
          pending = false;
          await readForward();
        }
      } finally {
        running = false;
      }
    }

    paging.current = {controller, refresh};
    return () => {
      controller.abort();
      restoreTitle();
      paging.current = null;
    };
  }, [room.id, room.membershipId, me.id]);
  useEffect(() => {
    void paging.current?.refresh();
  }, [room.id, room.membershipId, version]);
  useEffect(() => {
    if (!feed.current) return;
    if (preserve.current) {
      feed.current.scrollTop += feed.current.scrollHeight - preserve.current;
      preserve.current = 0;
    } else if (pinBottom.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [messages]);

  async function older() {
    const before = oldest.current;
    const signal = paging.current?.controller.signal;
    if (earlier || before === null || !signal || signal.aborted) return;
    setEarlier(true);
    try {
      const result = await api<Page>(`/rooms/${room.id}/messages?before=${before}`, 'GET', undefined, signal, room.membershipId);
      if (signal.aborted) return;
      oldest.current = result.messages[0]?.id ?? before;
      if (result.messages.length > 0) preserve.current = feed.current?.scrollHeight || 0;
      setMore(result.more);
      merge(result.messages);
      setNotice('');
    } catch (err) {
      if (!signal.aborted) showReadError(err);
    } finally {
      if (!signal.aborted) setEarlier(false);
    }
  }
  function focusComposer() {
    (preview ? previewToggle.current : editor.current)?.focus();
  }

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const signal = paging.current?.controller.signal;
    if (checking || !navigator.onLine || sending || tooLong || !text.trim() || !signal || signal.aborted) return;
    if (document.activeElement === (e.nativeEvent as SubmitEvent).submitter) focusComposer();
    const requestId = draft.requestId ?? crypto.randomUUID();
    updateDraft({text, requestId});
    setSending(true); setSendError('');
    try {
      const sent = await api<Message>(`/rooms/${room.id}/messages`, 'POST', {markdown: text, requestId}, signal, room.membershipId);
      if (signal.aborted) return;
      pinBottom.current = true;
      // 先让已有增量补拉使用原游标，以免跳过比本次发送更早的对端消息。
      merge([sent]);
      updateDraft({text: ''}); setPreview(false); onChange();
    } catch (err) {
      if (signal.aborted) return;
      if (err instanceof RequestError && err.status === 404) loseAccess();
      else {
        if (err instanceof RequestError && err.status === 409) updateDraft({text});
        setSendError(err instanceof RequestError ? err.message : '未收到发送确认。草稿已保留，可重试发送。');
      }
    } finally { if (!signal.aborted) setSending(false); }
  }
  return <section className="conversation">
    <header className="conversation-header">
      <button type="button" className="secondary" aria-label="返回会话列表" onClick={onBack}>返回</button>
      <div className="avatar" aria-hidden="true">{first(room.name)}</div>
      <div className="grow"><h1 ref={headingRef} tabIndex={-1} aria-describedby="conversation-privacy">{room.name}</h1><p>{room.kind === 'direct' ? `私聊 · @${room.peerUsername}` : `群组 · ${room.memberCount} 位成员`}</p>
        <button type="button" className="secondary composer-shortcut" onClick={focusComposer}>跳到消息编辑区</button>
      </div>
      {room.kind === 'group' && <div className="row conversation-tools">
        <button type="button" className="secondary" aria-expanded={panel === 'members'}
          onClick={() => setPanel(current => current === 'members' ? undefined : 'members')}>成员</button>
        <button type="button" className="secondary" aria-label="群 Bot" aria-expanded={panel === 'bots'} aria-controls={panel === 'bots' ? 'group-bots' : undefined}
          onClick={() => setPanel(current => current === 'bots' ? undefined : 'bots')}>Bot</button>
      </div>}
    </header>
    <p id="conversation-privacy" className="conversation-privacy">{room.kind === 'group'
      ? '普通群聊 · 群成员可读本次加入后的消息。服务器保存正文，有数据库或备份访问权的人可以读取。群 Bot 无权读取聊天正文和群历史。'
      : '普通会话 · 消息正文由服务器处理并保存，拥有数据库或备份访问权限的人可以读取。'}</p>
    {panel === 'members' && <Members room={room} me={me} version={version} getRoomSignal={() => paging.current?.controller.signal} onChange={onChange} onAccessLost={loseAccess} />}
    {panel === 'bots' && <GroupBots key={room.ownerId} room={room} canManage={room.ownerId === me.id} version={version}
      seenInstallations={seenBotInstallations} onChange={onChange} onAccessLost={loseAccess} />}
    <div className="message-feed" ref={feed} aria-label="聊天记录" onScroll={(e) => {
      const el = e.currentTarget;
      pinBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
    }}>
      {more && <button type="button" className="secondary older" onClick={older} disabled={earlier}>载入更早的消息</button>}
      {loaded && !messages.length && <div className="quiet">对话从第一条消息开始。</div>}
      {notice && <p role="alert" className="error">{notice}</p>}
      {messages.map((m) => <article className={`message ${m.author.id === me.id ? 'mine' : ''}`} key={m.id}>
        <div className="message-meta">
          <strong>{m.author.displayName}</strong>
          {'kind' in m.author && <span className="message-bot">Bot</span>}
          <time dateTime={new Date(m.sentAt).toISOString()}>{formatter.format(m.sentAt)}</time>
        </div>
        <div className="markdown"><MessageBody body={m.markdown} /></div>
        {room.kind === 'group' && <MessageReport room={room} messageId={m.id} getRoomSignal={() => paging.current?.controller.signal} />}
      </article>)}
    </div>
    <form className="composer" onSubmit={send}>
      <div className="compose-label"><label htmlFor="message">消息 <small>支持 Markdown</small></label>
        <button type="button" ref={previewToggle} className="text-button" aria-pressed={preview} onClick={() => setPreview(!preview)}>{preview ? '返回编辑' : '预览'}</button></div>
      {preview && <div className="markdown preview" aria-label="消息预览">{text.trim() ? <MessageBody body={text}/> : '还没有内容'}</div>}
      <textarea ref={editor} hidden={preview} id="message" aria-describedby={showRestoredHint ? 'restored-draft' : undefined}
        placeholder="写点什么…" value={text} readOnly={sending} onChange={(e) => {updateDraft({text: e.target.value});setSendError('');}}
        onKeyDown={e => {if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/>
      {checking ? <p role="status" className="subtle">会话尚未确认，暂停发送。连接恢复后将自动重试。</p> :
        roomNotice && <p role="status" className="subtle">{roomNotice}</p>}
      <div className="compose-actions">{composerError && <span className="error" role="alert">{composerError}</span>}
        {showRestoredHint && <span id="restored-draft" className="subtle">
          {draft.requestId ? '上次发送尚未确认。可重试发送，修改后将作为新消息发送。' : '已恢复未发送的草稿。'}
        </span>}
        <button className="primary" disabled={checking || sending || tooLong || !text.trim()}>{sending ? '发送中…' : sendError || draft.requestId ? '重试发送' : '发送'}</button></div>
    </form>
  </section>;
}

type RoomSelection = {id: number; membershipId: string | null};

function Workspace({me, onLogout, encryptedPreview}: {me: Account; onLogout: () => void; encryptedPreview?: boolean}) {
  const [{rooms, selected, roomNotice}, setRoomsView] = useState<{
    rooms: Room[]; selected?: RoomSelection; roomNotice?: string;
  }>({rooms: []});
  const [create, setCreate] = useState<Room['kind']>();
  const [manageBots, setManageBots] = useState(false);
  const [version, setVersion] = useState(0);
  const [checking, setChecking] = useState(true);
  const reconnecting = useRef(true);
  // Capture the review requirement synchronously without starting a second
  // list request when the UI changes from blocked to ready.
  function reviewRequired(required: boolean) {
    reconnecting.current = required;
    setChecking(required);
  }
  const [network, setNetwork] = useState(() => navigator.onLine ? '正在连接' : '已离线');
  const [error, setError] = useState('');
  const roomsRequest = useRef<AbortController | null>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const conversationHeading = useRef<HTMLHeadingElement>(null);
  const previousRoom = useRef<number | undefined>(undefined);
  const current = rooms.find(r => r.id === selected?.id);
  const roomId = current?.id;
  useLayoutEffect(() => {
    if (manageBots) return;
    const focusLost = document.activeElement === document.body;
    if (roomId !== undefined) {
      if (previousRoom.current !== roomId || focusLost) conversationHeading.current?.focus();
    } else if (focusLost) {
      const previousButton = previousRoom.current !== undefined ? document.getElementById(`room-${previousRoom.current}`) : null;
      (previousButton ?? listHeading.current)?.focus();
    }
    previousRoom.current = roomId;
  }, [roomId, current?.membershipId, manageBots]);
  const notify = () => setVersion(v => v + 1);
  const logoutRef = useRef(onLogout);
  logoutRef.current = onLogout;
  useEffect(() => {
    let events: EventSource | undefined;
    function suspendSending() {
      roomsRequest.current?.abort();
      reviewRequired(true);
    }
    function connect() {
      events?.close();
      events = new EventSource('/api/v1/events');
      events.addEventListener('sync', () => {setNetwork('已连接'); notify();});
      events.onerror = () => {
        suspendSending();
        if (navigator.onLine) {
          setNetwork('正在重连');
          notify();
        } else disconnect();
      };
    }
    function disconnect() {
      suspendSending();
      events?.close();
      setNetwork('已离线');
    }
    function resume() {
      suspendSending();
      setNetwork('正在重连');
      connect();
      notify();
    }
    if (navigator.onLine) connect();
    else disconnect();
    window.addEventListener('offline', disconnect);
    window.addEventListener('online', resume);
    // 反代缓冲或实时连接到上限时也能补拉。
    const interval = window.setInterval(() => { if (navigator.onLine) notify(); }, 12000);
    return () => {
      events?.close();
      window.clearInterval(interval);
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', resume);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    roomsRequest.current = controller;
    accountRooms(me, controller.signal, reconnecting.current)
      .then(result => {
        if (controller.signal.aborted) return;
        if (!result) {
          logoutRef.current();
          return;
        }
        retainDrafts(me.id, result);
        reviewRequired(!navigator.onLine);
        setRoomsView(view => {
          const next = result.find(room => room.id === view.selected?.id);
          if (next) {
            const changed = view.selected?.membershipId && view.selected.membershipId !== next.membershipId;
            return {rooms: result, selected: {id: next.id, membershipId: next.membershipId},
              roomNotice: changed ? '会话资格已更新。请核对历史，仍需发送的消息请重新输入。' : view.roomNotice};
          }
          if (view.selected && view.selected.membershipId !== null) {
            return {rooms: result, roomNotice: '此会话已不可访问'};
          }
          return {...view, rooms: result};
        });
        setError('');
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        if (err instanceof RequestError && err.status === 401) logoutRef.current();
        else {
          reviewRequired(true);
          setError(errorText(err));
        }
      });
    return () => controller.abort();
  }, [me, version]);
  function selectRoom(selection?: RoomSelection) {
    if (selection && selection.id === roomId) conversationHeading.current?.focus();
    setManageBots(false);
    setRoomsView(view => ({rooms: view.rooms, selected: selection}));
  }
  function loseRoom(room: Room) {
    roomsRequest.current?.abort();
    saveDraft(draftKey(me.id, room), {text: ''});
    setRoomsView(view => {
      const rooms = view.rooms.filter(candidate => candidate.id !== room.id || candidate.membershipId !== room.membershipId);
      if (view.selected?.id === room.id && view.selected.membershipId === room.membershipId) {
        return {rooms, roomNotice: '此会话已不可访问'};
      }
      return {...view, rooms};
    });
    notify();
  }
  return <main className={`workspace${current || manageBots ? ' has-room' : ''}`}>
    <aside className="rail">
      <div className="rail-top"><Brand /><div className="status-line">
        <span aria-hidden="true" className={`dot ${network === '已连接' ? 'online' : ''}`}/>
        <span role="status" aria-label="实时连接状态">{network}</span>
        <span className="host">{window.location.host}</span>
      </div></div>
      <div className="rail-controls"><h1 ref={listHeading} tabIndex={-1}>会话</h1><div className="row">
        <button className="secondary" type="button" ref={create === 'direct' ? createTrigger : undefined} onClick={() => setCreate('direct')}>新私聊</button>
        <button className="secondary" type="button" ref={create === 'group' ? createTrigger : undefined} onClick={() => setCreate('group')}>建群组</button>
      </div></div>
      {create && <NewRoom key={create} kind={create} onCancel={() => {createTrigger.current?.focus();setCreate(undefined);}}
        onOpen={id => {selectRoom({id, membershipId: null});setCreate(undefined);notify();}} />}
      {error && <p role="alert" className="error rail-error">{error}</p>}
      {!current && roomNotice && <p role="status" className="subtle rail-error">{roomNotice}</p>}
      <nav aria-label="会话列表" className="room-list">
        {rooms.length === 0 && <p className="subtle">还没有会话。从一个熟悉的用户名开始。</p>}
        {rooms.map(r => <button type="button" key={r.id} id={`room-${r.id}`} className={!manageBots && r.id === selected?.id ? 'room active' : 'room'} aria-current={!manageBots && r.id === selected?.id ? 'true' : undefined} onClick={() => {selectRoom({id: r.id, membershipId: r.membershipId});setCreate(undefined);}}>
          <span className="avatar" aria-hidden="true">{first(r.name)}</span><span className="room-text"><strong>{r.name}</strong><small>{r.kind === 'group' ? `群组 · ${r.memberCount} 人` : `@${r.peerUsername}`}</small></span>
        </button>)}
      </nav>
      <footer className="rail-foot"><div className="account-line"><div className="avatar" aria-hidden="true">{first(me.displayName)}</div><div className="grow"><strong>{me.displayName}</strong><small>@{me.username}</small></div>
        <button type="button" className="text-button" onClick={async () => {
          try {
            await api('/logout', 'POST');
            try { localStorage.setItem('radishchat-session-ended', crypto.randomUUID()); } catch { /* Other tabs recheck their session. */ }
            onLogout();
          } catch (err) {setError(errorText(err));}
        }}>退出</button></div>
        {encryptedPreview && <a className="text-button" href="/encrypted">加密私聊 · 候选</a>}
        <button type="button" className="text-button" aria-expanded={manageBots} onClick={() => {setCreate(undefined);setManageBots(value => !value);}}>管理 Bot</button>
        <ServerPicker />
      </footer>
    </aside>
    {manageBots ? <BotManager version={version} onChange={notify} onClose={() => setManageBots(false)} /> : current ?
      <Conversation key={current.id + ':' + current.membershipId} room={current} me={me} version={version} checking={checking} roomNotice={roomNotice} headingRef={conversationHeading} onChange={notify} onBack={() => selectRoom()} onAccessLost={() => loseRoom(current)} /> :
      <section className="welcome"><span className="eyebrow">RADISHCHAT WORKSPACE</span><h2>今天聊点什么？</h2><p>打开一个会话，或用对方在这个服务器上的用户名发起私聊。</p></section>}
  </main>;
}

function App() {
  const [info, setInfo] = useState<Info>();
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState('');
  const [accessVersion, setAccessVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api<Info>('/info', 'GET', undefined, controller.signal),
      api<Account>('/me', 'GET', undefined, controller.signal).catch(err => {
        if (err instanceof RequestError && err.status === 401) {
          if (!controller.signal.aborted) clearDrafts();
          return null;
        }
        throw err;
      }),
    ]).then(([current, user]) => { if (!controller.signal.aborted) {setAccount(user);setInfo(current);} })
      .catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  }, [accessVersion]);
  function returnToAccess() {
    clearDrafts();
    setAccount(null);
    setInfo(undefined);
    setError('');
    setAccessVersion(version => version + 1);
  }
  if (!info) return <main className="initial"><Brand /><p role={error ? 'alert' : 'status'}>{error || '正在连接服务器…'}</p>{error && <button className="secondary" onClick={() => window.location.reload()}>重试</button>}</main>;
  return account ? <Workspace key={account.id} me={account} onLogout={returnToAccess} encryptedPreview={info.encryptedChatPreview} /> : <Access info={info} onLogin={setAccount} onInfo={setInfo} />;
}

window.addEventListener('pageshow', event => {
  if (event.persisted) window.location.reload();
});

const root = createRoot(document.getElementById('root')!);
if (location.pathname === '/encrypted') {
  const EncryptedPage = lazy(() => import('./encryption/page').catch(() => ({
    default: () => <main className="initial"><p role="alert">无法加载加密私聊。</p><a href="/">返回普通会话</a></main>,
  })));
  root.render(<Suspense fallback={<main className="initial"><p role="status">正在加载加密私聊…</p><a href="/">返回普通会话</a></main>}>
    <EncryptedPage />
  </Suspense>);
} else {
  root.render(<StrictMode><App /></StrictMode>);
}
