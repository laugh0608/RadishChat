import { useEffect, useRef, useState, type FormEvent } from 'react';
import { backupPath, search, type Backup, type EncryptionAPI, type Room, type TextMessage } from './api';
import { newRecoveryKey, restoreHistory, type EncryptionClient } from './crypto';

export function MessageList({messages, label}: {messages: TextMessage[]; label: string}) {
  return <ol className="encrypted-messages" aria-label={label}>
    {messages.map(item => <li key={item.id} className={item.own ? 'encrypted-own' : ''}>
      <small>{item.own ? '我' : '对方'} · <time dateTime={new Date(item.sentAt).toISOString()}>{new Date(item.sentAt).toLocaleString('zh-CN')}</time>
        {item.expiresAt !== undefined && ' · 限时消息'}</small>
      <p>{item.body ?? '此设备无法解密这条消息。'}</p>
    </li>)}
  </ol>;
}

export type RunAction = (operation: () => Promise<void>) => void;

export function BackupPanel({api, client, busy, run}: {
  api: EncryptionAPI; client?: EncryptionClient; busy: boolean; run: RunAction;
}) {
  const [backups, setBackups] = useState<Backup[]>([]);
  const [selected, setSelected] = useState('');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [room, setRoom] = useState('');
  const [material, setMaterial] = useState('');
  const [recovered, setRecovered] = useState<TextMessage[]>();
  const [status, setStatus] = useState('');
  const recoveryInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; if (recoveryInput.current) recoveryInput.current.value = ''; }, []);

  const version = backups.find(item => item.version === selected);
  const ready = client?.device.state === 'active';
  async function refresh() {
    const items = await api.get<Backup[]>('/backups');
    if (mounted.current) setBackups(items);
  }
  async function loadRooms(value: string) {
    setSelected(value); setRooms([]); setRoom(''); setRecovered(undefined); setStatus('');
    if (!value) return;
    const result: Room[] = [];
    let after = '';
    do {
      const page = await api.get<{rooms: Room[]; next: string}>(backupPath(value) + '/rooms' + search({after}));
      result.push(...page.rooms);
      after = page.next;
    } while (after);
    if (mounted.current) setRooms(result);
  }
  function recover(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = recoveryInput.current;
    if (!version || !room || !input) return;
    const value = input.value;
    input.value = '';
    setRecovered(undefined); setStatus('');
    run(async () => {
      const messages = await restoreHistory(api, version, room, value);
      if (mounted.current) setRecovered(messages);
    });
  }
  return <section className="encrypted-section stack" aria-labelledby="backup-heading">
    <h2 id="backup-heading">密钥备份与历史恢复</h2>
    <p>备份只包含已上传的会话密钥。请在服务器之外保管恢复材料，换机时用它打开对应的历史。</p>
    <div className="row">
      <button className="secondary" type="button" disabled={busy} onClick={() => run(refresh)}>刷新备份列表</button>
      {ready && !material && <button className="secondary" type="button" disabled={busy}
        onClick={() => {setStatus(''); setMaterial(newRecoveryKey());}}>生成恢复材料</button>}
    </div>
    {ready && material && <div className="stack">
      <label>新恢复材料<input readOnly autoComplete="off" value={material} onFocus={e => e.currentTarget.select()} /></label>
      <div className="row">
        <button className="primary" type="button" disabled={busy} onClick={() => run(async () => {
          const backup = await client!.createBackup(material);
          const count = await client!.uploadBackup(backup);
          if (mounted.current) {
            setMaterial('');
            setStatus(count === undefined ? '已创建备份。这台设备目前没有可上传的会话密钥。' : `备份已有 ${count} 把会话密钥。`);
          }
          await refresh();
        })}>我已保存，开始备份</button>
        <button className="secondary" type="button" disabled={busy} onClick={() => setMaterial('')}>清除屏幕上的材料</button>
      </div>
    </div>}
    {backups.length > 0 && <label>备份版本<select value={version ? selected : ''} disabled={busy} onChange={e => {
      const value = e.currentTarget.value;
      run(() => loadRooms(value));
    }}>
      <option value="">选择一个版本</option>
      {backups.map(item => <option key={item.version} value={item.version}>{item.writable ? '可更新' : '只读'} · {item.version}</option>)}
    </select></label>}
    {ready && version && <div className="row">
      {version.writable && <button className="secondary" type="button" disabled={busy} onClick={() => run(async () => {
        const count = await client!.uploadBackup(version);
        if (mounted.current) setStatus(count === undefined ? '当前没有待上传的会话密钥。' : `备份已有 ${count} 把会话密钥。`);
        await loadRooms(version.version);
      })}>上传此设备的会话密钥</button>}
      <button className="secondary" type="button" disabled={busy} onClick={() => {
        if (window.confirm('删除所选备份版本及服务器持有的会话密钥？')) run(async () => {
          await api.change(backupPath(version.version), 'DELETE');
          await loadRooms('');
          await refresh();
          if (mounted.current) setStatus('备份版本已删除。');
        });
      }}>删除所选版本</button>
    </div>}
    {version && rooms.length > 0 && <form className="stack" onSubmit={recover}>
      <label>要恢复的私聊<select value={room} required disabled={busy} onChange={e => {
        setRoom(e.currentTarget.value); setRecovered(undefined);
        if (recoveryInput.current) recoveryInput.current.value = '';
      }}>
        <option value="">选择一个私聊</option>
        {rooms.map(item => <option value={item.id} key={item.id}>@{item.peerUsername}</option>)}
      </select></label>
      <label>历史恢复材料<input type="password" ref={recoveryInput} autoComplete="off" spellCheck={false} required maxLength={128} /></label>
      <button className="primary" disabled={busy || !room}>恢复所选历史</button>
    </form>}
    {version && rooms.length === 0 && <p className="subtle">这个版本暂时没有可恢复的私聊。</p>}
    {recovered && <>
      <h3>恢复的历史</h3>
      <p role="status">已解密 {recovered.filter(item => item.body !== undefined).length} 条消息。关闭面板会清除已打开的历史。</p>
      <MessageList messages={recovered} label="恢复的历史" />
    </>}
    {status && <p role="status">{status}</p>}
  </section>;
}
