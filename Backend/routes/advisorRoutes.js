import express from 'express'
import axios from 'axios'
import { randomUUID } from 'node:crypto'
import AdvisorTurn from '../models/AdvisorTurn.js'
import { authMiddleware, requireRole } from '../middlewares/authMiddleware.js'

const router = express.Router()
router.use(authMiddleware, requireRole(['citizen']))
const model = axios.create({ baseURL: process.env.AI_API_URL || 'http://127.0.0.1:8000', timeout: 240000 })
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const tools = ['query', 'fir', 'checklist', 'analyze', 'evidence', 'workflow', 'risk', 'timeline', 'case-builder']
const fields = 'chat sequence requestId question evidence goal tool status answer error createdAt'
const interrupted = 'The reply was interrupted. Send your question again.'
const expired = turn => turn?.status === 'pending' && Date.now() - turn.createdAt.getTime() > 250000

router.get('/', async (req, res) => {
  const chats = await AdvisorTurn.aggregate([
    { $match: { owner: req.user._id } },
    { $sort: { chat: 1, sequence: 1 } },
    { $group: { _id: '$chat', title: { $first: '$question' }, updatedAt: { $max: '$updatedAt' } } },
    { $sort: { updatedAt: -1 } },
  ])
  res.json(chats)
})

router.param('chat', (req, res, next, chat) => uuid.test(chat) ? next() : res.sendStatus(400))
router.delete('/:chat', async (req, res) => {
  await AdvisorTurn.deleteMany({ owner: req.user._id, chat: req.params.chat })
  res.sendStatus(204)
})
router.get('/:chat', async (req, res) => {
  const turns = await AdvisorTurn.find({ owner: req.user._id, chat: req.params.chat }).sort('sequence').select(fields).lean()
  for (const turn of turns) {
    if (expired(turn)) Object.assign(turn, { status: 'failed', error: interrupted })
  }
  res.json(turns)
})

async function invoke(tool, question, language, evidence, goal, recent, scope) {
  const conversation = recent.map(t => {
    const answer = t.answer?.summary || t.answer?.question || t.answer?.overall_assessment || ''
    return 'User: ' + t.question.slice(0, 600) + '\nAdvisor: ' + answer.slice(0, 350)
  }).join('\n').slice(-5000)
  if (tool === 'query') {
    const last = recent.at(-1)
    const previous_topic = [last?.question, last?.answer?.summary].filter(Boolean).join(' ').slice(0, 2000)
    return (await model.post('/query', { query: question, language, conversation, previous_topic })).data
  }
  if (tool === 'checklist') return (await model.get('/fir/checklist')).data
  if (tool === 'fir') {
    const scenario = conversation
      ? ('Earlier discussion (use only facts clearly about the same incident):\n' + conversation + '\nCurrent request: ' + question).slice(-3000)
      : question
    if (scenario.length < 20) return { clarification: 'What happened, where and when? Share the details you want included in the complaint.' }
    return (await model.post('/fir', { scenario, language, complaint_only: true })).data
  }
  if (tool === 'case-builder') {
    const last = await AdvisorTurn.findOne({ ...scope, tool, status: 'done' }).sort('-sequence').lean()
    const previous = last?.answer
    const previous_profile = previous?.stage ? { ...previous.collected_so_far, stage: previous.stage } : previous?.case_profile
    return (await model.post('/case-builder', { user_message: question, language, session_id: randomUUID(), previous_profile })).data
  }
  const scenario = [...recent.map(t => t.question), question].join('\n').slice(-3000)
  if (scenario.length < 20) throw new Error('Describe the incident in at least 20 characters for this tool.')
  return (await model.post('/' + tool, { scenario, language, available_evidence: evidence, goal: goal || question })).data
}

router.post('/:chat', async (req, res) => {
  const { language = 'english', requestId, sequence, evidence = [], goal = '' } = req.body
  const question = typeof req.body.question === 'string' ? req.body.question.trim() : ''
  const wantsDraft = /\b(?:draft|write|prepare|compose)\s+(?:(?:a|an|the|my|me|formal|police|written|criminal)\s+)*(?:fir|complaint)\b/i.test(question)
  let tool = req.body.tool ?? (wantsDraft ? 'fir' : 'query')
  if (!tools.includes(tool) || !['english','hindi','marathi'].includes(language) || !uuid.test(requestId)
      || !Number.isSafeInteger(sequence) || sequence < 1 || question.length < (tool === 'query' ? 5 : 2)
      || question.length > 2000 || !Array.isArray(evidence) || evidence.length > 50
      || !evidence.every(e => typeof e === 'string' && e.length <= 1000) || typeof goal !== 'string' || goal.length > 1000) {
    return res.status(400).json({ message: 'Check the message length and tool details.' })
  }
  const scope = { owner: req.user._id, chat: req.params.chat }
  const duplicate = await AdvisorTurn.findOne({ ...scope, requestId }).select(fields)
  if (duplicate) return res.json(duplicate)
  const last = await AdvisorTurn.findOne(scope).sort('-sequence')
  if (!req.body.tool && last?.tool === 'fir' && last.answer?.clarification) tool = 'fir'
  if (expired(last)) {
    await AdvisorTurn.updateOne({ _id: last._id, status: 'pending' }, { status: 'failed', error: interrupted })
  } else if (last?.status === 'pending') {
    return res.status(409).json({ message: 'A reply is already in progress in this chat.' })
  }
  if (sequence !== (last?.sequence || 0) + 1) return res.status(409).json({ message: 'This chat has changed. Reopen it before sending.' })
  let turn
  try {
    turn = await AdvisorTurn.create({ ...scope, sequence, requestId, question, evidence, goal, tool })
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'This message was already submitted. Reopen the chat.' })
    throw err
  }
  try {
    const recent = await AdvisorTurn.find({ ...scope, status: 'done' }).sort('-sequence').limit(5).lean()
    const answer = await invoke(tool, question, language, evidence, goal, recent.reverse(), scope)
    if (answer.error) throw new Error('The model could not complete this request. Please try again.')
    turn.answer = answer
    turn.status = 'done'
  } catch (err) {
    const detail = err.response?.data?.detail
    turn.error = typeof detail === 'string' ? detail : axios.isAxiosError(err) ? 'The model service is unavailable. Please try again.' : err.message
    turn.status = 'failed'
  }
  await turn.save()
  res.json(turn.toObject())
})

export default router
