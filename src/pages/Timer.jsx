import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../context.jsx';
import * as db from '../firebase.mjs';
import { parseLevels, timerStart, advanceTimer, timerDocument } from '../domain.mjs';
import {
  Header,
  Button,
  Panel,
  Modal,
  SaveForm,
  Field,
  TextArea,
  Table,
  ErrorBox,
  Confirm,
} from '../components/ui.jsx';
const DEFAULT = '25,50,0,15\n50,100,0,15\n75,150,0,15\n休息,5\n100,200,200,15\n150,300,300,15';
const livePath = (clubId) => `clubs/${clubId}/timerLive/current`;
export default function Timer() {
  const { clubId, data, save, notify, user } = useApp();
  const key = 'ucms-timer-' + clubId;
  const [snapshot] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || 'null');
    } catch {
      return null;
    }
  });
  const [text, setText] = useState(snapshot?.text || DEFAULT);
  const [levels, setLevels] = useState(() => {
    try {
      return parseLevels(snapshot?.text || DEFAULT);
    } catch {
      return parseLevels(DEFAULT);
    }
  });
  const [state, setState] = useState(() => {
    try {
      const ls = parseLevels(snapshot?.text || DEFAULT);
      return snapshot?.state && snapshot.state.index >= 0 && snapshot.state.index < ls.length
        ? advanceTimer(ls, snapshot.state, Date.now())
        : timerStart(ls);
    } catch {
      return timerStart(parseLevels(DEFAULT));
    }
  });
  const [editing, setEditing] = useState(false),
    [saveDialog, setSaveDialog] = useState(false),
    [confirming, setConfirming] = useState(null),
    [error, setError] = useState(null);
  const display = useRef();
  const remoteRef = useRef(null);
  const writingRef = useRef(false);
  const textRef = useRef(text);
  const levelsRef = useRef(levels);
  const stateRef = useRef(state);
  textRef.current = text;
  levelsRef.current = levels;
  stateRef.current = state;
  function adopt(doc) {
    const ls = parseLevels(doc.text);
    const index = Math.min(Math.max(doc.index, 0), ls.length - 1);
    const base = {
      index,
      remaining: doc.remaining,
      running: doc.running,
      finished: doc.finished,
      deadline: doc.deadline,
    };
    remoteRef.current = doc;
    setText(doc.text);
    setLevels(ls);
    setState(doc.running ? advanceTimer(ls, base, Date.now()) : { ...base, deadline: 0 });
  }
  async function persist(nextText, nextState) {
    writingRef.current = true;
    try {
      const existing = remoteRef.current;
      const now = Date.now();
      await db.save(
        livePath(clubId),
        {
          ...timerDocument(nextText, nextState),
          createdAt: existing?.createdAt || now,
          createdBy: existing?.createdBy || user.uid,
          updatedAt: now,
        },
        existing,
      );
      remoteRef.current = await db.get(livePath(clubId));
    } catch (e) {
      if (e.code === 'FAILED_PRECONDITION') {
        const saved = await db.get(livePath(clubId));
        if (saved) adopt(saved);
        throw Error('另一台裝置剛剛更新了計時，已改為顯示最新狀態');
      }
      throw e;
    } finally {
      writingRef.current = false;
    }
  }
  async function publish(nextText, nextLevels, nextState) {
    setText(nextText);
    setLevels(nextLevels);
    setState(nextState);
    await persist(nextText, nextState);
  }
  useEffect(() => {
    if (!state.running) return;
    const t = setInterval(() => setState((s) => advanceTimer(levels, s, Date.now())), 250);
    return () => clearInterval(t);
  }, [state.running, levels]);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify({ text, state }));
    } catch {}
  }, [key, text, state]);
  useEffect(() => {
    let stop = false;
    remoteRef.current = null;
    async function pull() {
      if (writingRef.current || stop) return;
      try {
        const doc = await db.get(livePath(clubId));
        if (stop || writingRef.current || !doc) return;
        const known = remoteRef.current?._updateTime;
        if (known && doc._updateTime <= known) return;
        adopt(doc);
      } catch (e) {
        if (!stop) setError(e);
      }
    }
    pull();
    const t = setInterval(pull, 2000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [clubId]);
  function apply(value) {
    const ls = parseLevels(value);
    return publish(value, ls, timerStart(ls));
  }
  const safeIndex = Math.min(Math.max(state.index, 0), Math.max(levels.length - 1, 0));
  const level = levels[safeIndex];
  async function toggle() {
    const s = stateRef.current;
    if (s.finished) return;
    const next = s.running
      ? { ...advanceTimer(levelsRef.current, s, Date.now()), running: false, deadline: 0 }
      : { ...s, running: true, deadline: Date.now() + s.remaining * 1000 };
    try {
      await publish(textRef.current, levelsRef.current, next);
    } catch (e) {
      setError(e);
    }
  }
  async function next() {
    const s = stateRef.current;
    const ls = levelsRef.current;
    const following =
      s.index + 1 < ls.length
        ? {
            ...s,
            index: s.index + 1,
            remaining: ls[s.index + 1].seconds,
            deadline: s.running ? Date.now() + ls[s.index + 1].seconds * 1000 : 0,
            finished: false,
          }
        : { ...s, finished: true, running: false, remaining: 0, deadline: 0 };
    try {
      await publish(textRef.current, ls, following);
    } catch (e) {
      setError(e);
    }
  }
  return (
    <>
      <Header title="專注賽事的每一刻。">
        <Button onClick={() => setEditing(true)}>設定級別</Button>
        <Button onClick={() => setSaveDialog(true)}>儲存結構</Button>
      </Header>
      <ErrorBox error={error} />
      <div ref={display} className={'timer-stage ' + (level.rest ? 'rest' : '')}>
        <div className="timer-top">
          <span className="tag">
            {state.finished ? '已結束' : level.rest ? '休息時間' : level.label}
          </span>
          <button
            type="button"
            className="button"
            onClick={async () => {
              try {
                if (document.fullscreenElement) await document.exitFullscreen();
                else await display.current.requestFullscreen();
              } catch {
                setError(Error('此瀏覽器無法開啟全螢幕'));
              }
            }}
          >
            全螢幕
          </button>
        </div>
        <div className="timer-value" role="timer" aria-label="剩餘時間">
          {String(Math.floor(state.remaining / 60)).padStart(2, '0')}
          <span>:</span>
          {String(state.remaining % 60).padStart(2, '0')}
        </div>
        <div className="blind-values">
          <div>
            <span>小盲注</span>
            <strong>{level.small.toLocaleString()}</strong>
          </div>
          <div>
            <span>大盲注</span>
            <strong>{level.big.toLocaleString()}</strong>
          </div>
          <div>
            <span>前注</span>
            <strong>{level.ante.toLocaleString()}</strong>
          </div>
        </div>
        <div className="timer-controls">
          <Button kind="primary" onClick={toggle} disabled={state.finished}>
            {state.running ? '暫停' : state.finished ? '已結束' : '開始 / 繼續'}
          </Button>
          <Button onClick={next} disabled={state.finished}>
            下一級
          </Button>
          <Button
            onClick={() =>
              setConfirming({
                title: '重設計時',
                message: '重設目前計時，從第一級開始？其他裝置會一起回到第一級。',
                run: () =>
                  publish(textRef.current, levelsRef.current, timerStart(levelsRef.current)),
              })
            }
          >
            重設
          </Button>
        </div>
        <p className="caption">
          {state.finished
            ? '本場計時已完成'
            : state.running
              ? '計時中 · 其他裝置依同一個截止時間校正'
              : state.index === 0 && state.remaining === levels[0].seconds
                ? '尚未開始'
                : '已暫停'}
          {levels[state.index + 1]
            ? ` · 下一級：${levels[state.index + 1].rest ? '休息' : levels[state.index + 1].small + ' / ' + levels[state.index + 1].big}`
            : ''}
        </p>
      </div>
      <Panel
        title="盲注結構"
        className="section-gap"
        action={
          <select
            aria-label="載入已存結構"
            value=""
            disabled={state.running}
            onChange={(e) => {
              const s = data.blindStructures?.find((r) => r.id === e.target.value);
              if (s)
                setConfirming({
                  title: '載入盲注結構',
                  message: `載入「${s.title}」將重設計時，確定繼續？`,
                  run: () => apply(s.text),
                });
            }}
          >
            <option value="">載入已存結構</option>
            {(data.blindStructures || []).map((r) => (
              <option value={r.id} key={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        }
      >
        <Table headers={['級別', '小盲 / 大盲', '前注', '時間']}>
          {levels.map((l, i) => (
            <tr key={i} className={i === state.index ? 'current-level' : ''}>
              <td>{l.label}</td>
              <td>{l.rest ? '—' : `${l.small} / ${l.big}`}</td>
              <td>{l.ante}</td>
              <td>{l.seconds / 60} 分鐘</td>
            </tr>
          ))}
        </Table>
        <p className="caption">
          計時狀態存在這個社團的共用文件，約每 2
          秒同步到其他裝置。還沒開始同步前，這台瀏覽器會先保留一份備份。
        </p>
      </Panel>
      {editing && (
        <Modal title="設定盲注級別" onClose={() => setEditing(false)}>
          <SaveForm
            onCancel={() => setEditing(false)}
            submitLabel="套用並重設"
            onSubmit={async (f) => {
              await apply(f.get('levels'));
              setEditing(false);
            }}
          >
            <TextArea
              label="每行：小盲,大盲,前注,分鐘；休息行：休息,分鐘"
              name="levels"
              defaultValue={text}
              rows={10}
              required
            />
            <p className="caption">套用後會重設計時至第一級，並同步到其他裝置。</p>
          </SaveForm>
        </Modal>
      )}
      {confirming && (
        <Confirm
          title={confirming.title}
          confirmLabel="確定重設"
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await confirming.run();
          }}
        >
          {confirming.message}
        </Confirm>
      )}
      {saveDialog && (
        <Modal title="儲存盲注結構" onClose={() => setSaveDialog(false)}>
          <SaveForm
            onCancel={() => setSaveDialog(false)}
            onSubmit={async (f) => {
              await save('blindStructures', { title: f.get('title').trim(), text });
              setSaveDialog(false);
              notify('已儲存結構');
            }}
          >
            <Field label="結構名稱" name="title" required />
          </SaveForm>
        </Modal>
      )}
    </>
  );
}
