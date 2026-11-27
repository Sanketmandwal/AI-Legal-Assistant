import { useState } from 'react'
import { BookOpen, Library, Loader2, Search } from 'lucide-react'
import { aiApi } from '@/api/aiApi'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

const acts = [
  ['', 'All indexed Acts'], ['BNS', 'Bharatiya Nyaya Sanhita'], ['BNSS', 'Bharatiya Nagarik Suraksha Sanhita'],
  ['BSA', 'Bharatiya Sakshya Adhiniyam'], ['Constitution', 'Constitution of India'],
  ['Contract', 'Indian Contract Act'], ['IPC', 'Indian Penal Code (archive)'],
]
const examples = ['What does Article 21 protect?', 'Explain IPC Section 158', 'What is snatching under BNS?']

export default function AILegalResearch() {
  const [query, setQuery] = useState('')
  const [act, setAct] = useState('')
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const term = query.trim()
  const searchText = act && /^\d{1,3}[a-z]{0,2}$/i.test(term)
    ? (act === 'Constitution' ? 'Article ' : 'Section ') + term : term
  async function search(e) {
    e.preventDefault()
    if (busy || searchText.length < 5) return
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const answer = await aiApi.query(searchText, 'researcher', null, act)
      if (answer.error || !answer.summary && !answer.explanation) throw new Error(answer.error || 'The research service returned an incomplete answer.')
      setResult(answer)
    } catch (err) {
      const detail = err.response?.data?.detail
      setError(typeof detail === 'string' ? detail : err.response ? 'Research could not be completed. Try again.' : err.message)
    } finally { setBusy(false) }
  }
  return <div className="mx-auto max-w-4xl space-y-5 pb-8">
    <header className="rounded-3xl bg-[#153e38] px-6 py-7 text-white sm:px-9">
      <Library className="mb-4 size-6 text-teal-200"/>
      <h1 className="font-serif text-3xl tracking-tight sm:text-4xl">Legal research</h1>
      <p className="mt-2 max-w-xl text-sm leading-6 text-teal-50">Look up an Indian law or explore a legal question. Read the explanation alongside the passages used to answer it.</p>
    </header>
    <form onSubmit={search} className="space-y-4 rounded-2xl border bg-white p-5 shadow-sm sm:p-7">
      <label htmlFor="research-question" className="font-semibold">Research question</label>
      <Textarea id="research-question" rows={3} maxLength={2000} value={query} disabled={busy} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if(e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form.requestSubmit() } }} placeholder="Enter a question, Act or section number"/>
      <div className="flex flex-wrap gap-2">{examples.map(text => <button key={text} type="button" disabled={busy} onClick={() => {setQuery(text); setAct('')}} className="rounded-full border px-3 py-1 text-xs text-slate-600 hover:bg-teal-50">{text}</button>)}</div>
      <div className="flex flex-wrap items-end justify-between gap-3 border-t pt-4">
        <label className="grid gap-1 text-xs font-medium text-slate-600">Search within
          <select value={act} disabled={busy} onChange={e => setAct(e.target.value)} className="max-w-full rounded-lg border bg-white p-2 text-sm text-slate-900">{acts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        </label>
        <Button type="submit" disabled={busy || searchText.length < 5} className="bg-teal-700 hover:bg-teal-800">{busy ? <Loader2 className="size-4 animate-spin"/> : <Search className="size-4"/>}{busy ? 'Searching…' : 'Search laws'}</Button>
      </div>
    </form>
    {error && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">{error}</p>}
    {result && <article className="space-y-5 rounded-2xl border bg-white p-6 shadow-sm sm:p-8">
      <h2 className="flex items-center gap-2 font-serif text-2xl"><BookOpen className="size-5 text-teal-700"/>Research findings</h2>
      <p className="leading-7">{result.summary}</p>
      {result.explanation !== result.summary && <p className="whitespace-pre-line text-sm leading-7 text-slate-700">{result.explanation}</p>}
      {result.legal_provisions?.map((p,i) => <section key={i} className="space-y-2 rounded-xl border-l-4 border-teal-600 bg-slate-50 p-4">
        <h3 className="text-sm font-semibold">{[p.act,p.section,p.title].filter(Boolean).join(' · ')}</h3>
        {p.verified === false || p._quote_check?.flag === 'NOT_FOUND' ? <p className="text-xs text-amber-800">Citation needs verification against the original Act.</p> : p.exact_quote && <blockquote className="font-serif text-base leading-7">{p.exact_quote}</blockquote>}
        <p className="text-sm leading-6">{p.interpretation || p.description}</p>
        {p.relevance && <p className="text-sm text-slate-600">{p.relevance}</p>}
      </section>)}
      {result.limitations && <p className="text-sm text-slate-600">{result.limitations}</p>}
      {result.retrieved_sources?.length > 0 && <details className="border-t pt-4 text-sm"><summary className="cursor-pointer font-semibold">Indexed sources searched</summary><ul className="mt-2 list-disc space-y-1 pl-5">{[...new Set(result.retrieved_sources.map(s => [s.act,s.section,s.title].filter(Boolean).join(' · ')))].map(s => <li key={s}>{s}</li>)}</ul></details>}
      {result.source_url?.startsWith('https://www.indiacode.nic.in/') && <a className="block text-sm font-semibold text-teal-700 underline" href={result.source_url} target="_blank" rel="noreferrer">Read the original Act on India Code</a>}
      {result.disclaimer && <p className="text-xs text-slate-500">{result.disclaimer}</p>}
    </article>}
  </div>
}
