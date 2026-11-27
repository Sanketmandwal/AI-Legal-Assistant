import { useEffect, useRef, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSelector } from 'react-redux'
import { ArrowUp, ArrowUpRight, BookOpen, ListChecks, MessageSquare, PanelLeft, Scale, SquarePen, Trash2 } from 'lucide-react'
import client from '@/api/axiosClient'
import ConfirmDialog from '@/components/shared/ConfirmDialog'
import toast from 'react-hot-toast'
import './advisor.css'

const tools = {
  query: 'Ask the advisor', fir: 'Draft an FIR', checklist: 'FIR checklist',
  evidence: 'Review evidence', analyze: 'Analyze a case', workflow: 'Plan next steps',
  risk: 'Assess risks', timeline: 'Build a timeline', 'case-builder': 'Guided case builder',
}
const prompts = [
  [BookOpen, 'Understand a law', 'What does IPC Section 158 cover?'],
  [ListChecks, 'Plan my next steps', 'Someone snatched my phone from my hand in a park. What should I do?'],
]
const hidden = new Set(['session_id', 'retrieved_sources', 'semantic_validation', '_validation', 'query_meta', 'feature', 'confidence', 'disclaimer', 'type', 'section_title', 'verified', 'source_url'])
const label = key => key.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase())

function Value({ value }) {
  if (Array.isArray(value)) return <ol>{value.map((item, i) => <li key={i}><Value value={item} /></li>)}</ol>
  if (value && typeof value === 'object') return <dl>{Object.entries(value).filter(visible).map(([k, v]) => <div key={k}><dt>{label(k)}</dt><dd><Value value={v} /></dd></div>)}</dl>
  return <span>{String(value ?? '')}</span>
}
function visible([key, value]) {
  return !hidden.has(key) && !key.startsWith('_') && value != null && value !== '' && (!Array.isArray(value) || value.length > 0)
}
function Reply({ turn }) {
  const a = turn.answer || {}
  if (turn.status === 'pending') return <p role="status">{Date.now() - new Date(turn.createdAt) > 250000 ? 'Reply interrupted. You can send your question again.' : 'Preparing your reply…'}</p>
  if (turn.status === 'failed') return <p role="alert">{turn.error}</p>
  if (a.clarification) return <p>{a.clarification}</p>
  if (turn.tool === 'fir') return <>
    <h3>Complaint draft</h3>
    <p>{a.draft || 'This saved response did not include a complaint letter. Ask the advisor to draft it again.'}</p>
  </>
  const advice = turn.tool === 'query' || a.type === 'FOLLOWUP_QUERY'
  return <>
    {advice ? <>
      <p>{a.summary || a.explanation}</p>
      {a.summary && a.explanation && a.explanation !== a.summary && <p className="advisor-detail">{a.explanation}</p>}
      {a.example && <><h3>Worked example</h3><Value value={a.example}/></>}
      {a.recommended_actions?.length > 0 && <><h3>What to do next</h3><Value value={a.recommended_actions} /></>}
      {a.legal_provisions?.length > 0 && <><h3>How the law applies</h3>{a.legal_provisions.map((p, i) => <section key={i} className="advisor-law"><strong>{p.act} · {p.section}</strong><p>{a.source_url ? p.interpretation || p.relevance : p.relevance || p.interpretation}</p>{p.exact_quote && <details><summary>Read source passage</summary><blockquote>{p.exact_quote}</blockquote></details>}</section>)}</>}
      {a.limitations && <p className="advisor-note">{a.limitations}</p>}
      {a.source_url?.startsWith('https://www.indiacode.nic.in/') && <a href={a.source_url} target="_blank" rel="noreferrer">Open original Act on India Code ↗</a>}
    </> : a.type === 'QUESTION' ? <p>{a.question}</p> : <Value value={a} />}
  </>
}

function Thread({ chat, account, openHistory }) {
  const cache = useQueryClient()
  const key = ['advisor-thread', account, chat]
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const bottom = useRef(null)
  const thread = useQuery({ queryKey: key, queryFn: async () => (await client.get('/advisor/' + chat)).data,
    refetchInterval: q => q.state.data?.at(-1)?.status === 'pending' ? 3000 : false })
  const turns = thread.data || []
  const last = turns.at(-1)
  const pending = sending || (last?.status === 'pending' && Date.now() - new Date(last.createdAt) < 250000)
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }) }, [last?.sequence, last?.status])

  async function send(e) {
    e.preventDefault()
    const question = draft.trim()
    if (pending || !question || !thread.isSuccess) return
    if (question.length < 5) { setError('Add a little more detail to your question.'); return }
    setSending(true)
    setError('')
    const requestId = crypto.randomUUID()
    const sequence = turns.length + 1
    const languageCode = localStorage.getItem('i18nextLng') || 'en'
    await cache.cancelQueries({ queryKey: key })
    cache.setQueryData(key, [...turns, { question, tool: 'query', sequence, requestId, status: 'pending', createdAt: new Date().toISOString() }])
    setDraft('')
    try {
      await client.post('/advisor/' + chat, { question, sequence, requestId, 
        language: languageCode.startsWith('hi') ? 'hindi' : languageCode.startsWith('mr') ? 'marathi' : 'english' }, { timeout: 255000 })
    } catch (err) {
      setError(err.response?.data?.message || 'Could not confirm delivery. Check the conversation before sending again.')
      setDraft(question)
    } finally {
      await Promise.all([cache.invalidateQueries({ queryKey: key }), cache.invalidateQueries({ queryKey: ['advisor-chats', account] })])
      setSending(false)
    }
  }

  return <section className="advisor-thread">
    <header><button type="button" onClick={openHistory} aria-label="Toggle chat history"><PanelLeft size={19}/></button><strong>Legal advisor</strong>{turns.length > 0 && <span> / {turns[0].question}</span>}</header>
    <div className="advisor-scroll">
      {thread.isLoading ? <p className="advisor-state">Opening conversation…</p> : thread.isError ? <button className="advisor-state" onClick={() => thread.refetch()}>Could not load conversation. Retry</button> : turns.length === 0 ? <div className="advisor-welcome">
        <div className="advisor-mark"><Scale size={27}/></div><h1>How can I help you today?</h1><p>Describe your situation or ask about Indian law.</p>
        <div className="advisor-prompts">{prompts.map(([Icon, title, text]) => <button key={title} onClick={() => setDraft(text)}><Icon size={18}/>{title}<ArrowUpRight size={15}/></button>)}</div>
      </div> : <div className="advisor-transcript">{turns.map(t => <article key={t.requestId}><div className="advisor-user">{t.question}{t.goal && <p>Goal: {t.goal}</p>}{t.evidence?.length > 0 && <p>Evidence: {t.evidence.join(", ")}</p>}</div><div className="advisor-byline"><Scale size={16}/>{t.tool === 'query' ? 'Legal advisor' : tools[t.tool]}</div><div className="advisor-reply"><Reply turn={t}/></div></article>)}<div ref={bottom}/></div>}
    </div>
    <div className="advisor-compose"><form onSubmit={send}>
      <textarea aria-label="Message" placeholder="Message the legal advisor…" value={draft} maxLength={2000} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form.requestSubmit() } }}/>
      <div className="advisor-controls"><button type="submit" aria-label="Send message" disabled={pending || !thread.isSuccess || !draft.trim()}><ArrowUp size={18}/></button></div>
    </form>{error && <p role="alert">{error}</p>}<small>AI guidance can contain mistakes. Verify important legal details with a qualified lawyer.</small></div>
  </section>
}

export default function AILegalAdvisor() {
  const [params, setParams] = useSearchParams()
  const [draftId] = useState(() => crypto.randomUUID())
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 760)
  const account = useSelector(state => state.auth.user?._id || state.auth.user?.id || state.auth.user?.email)
  const cache = useQueryClient()
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const chat = params.get('chat')
  const chats = useQuery({ queryKey: ['advisor-chats', account], queryFn: async () => (await client.get('/advisor')).data })
  function openChat(id) { setParams({ chat: id }); if (window.innerWidth < 760) setSidebar(false) }
  async function deleteChat() {
    if (!deleteTarget || deleting) return
    const id = deleteTarget._id
    setDeleting(true)
    try {
      await client.delete('/advisor/' + id)
      await cache.cancelQueries({ queryKey: ['advisor-chats', account] })
      cache.setQueryData(['advisor-chats', account], old => old?.filter(c => c._id !== id))
      if (chat === id) setParams({ chat: crypto.randomUUID() }, { replace: true })
      cache.removeQueries({ queryKey: ['advisor-thread', account, id] })
      setDeleteTarget(null)
    } catch {
      toast.error('Could not delete this chat. Please try again.')
    } finally {
      setDeleting(false)
    }
  }
  if (!chat) return <Navigate replace to={'?chat=' + draftId}/>
  return <div className="advisor-app">
    {sidebar && <aside aria-label="Chat history"><div className="advisor-brand"><Scale size={21}/> Legal workspace<button className="advisor-close" aria-label="Close history" onClick={() => setSidebar(false)}>×</button></div>
      <button className="advisor-new" onClick={() => openChat(crypto.randomUUID())}><SquarePen size={16}/>New chat</button><h2>Chat history</h2>
      {chats.isError ? <button onClick={() => chats.refetch()}>Retry loading history</button> : chats.isLoading ? <p>Loading chats…</p> : !chats.data.length ? <p>Your conversations will appear here.</p> : chats.data.map(c => <div className="advisor-history-row" key={c._id}><button className="advisor-history" aria-current={chat === c._id ? 'page' : undefined} onClick={() => openChat(c._id)}><MessageSquare size={15}/><span>{c.title}</span></button><button className="advisor-delete" aria-label={'Delete chat: ' + c.title} title="Delete chat" onClick={() => setDeleteTarget(c)}><Trash2 size={15}/></button></div>)}
    </aside>}
    <ConfirmDialog open={Boolean(deleteTarget)} onOpenChange={open => { if (!open && !deleting) setDeleteTarget(null) }}
      title="Delete chat?" description={'Permanently delete “' + (deleteTarget?.title || '') + '” and all its messages?'}
      confirmLabel="Delete chat" variant="danger" loading={deleting} onConfirm={deleteChat}/>
    <Thread key={chat} chat={chat} account={account} openHistory={() => setSidebar(v => !v)}/>
  </div>
}
