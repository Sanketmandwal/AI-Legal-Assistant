import mongoose from 'mongoose'

const schema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, required: true },
  chat: { type: String, required: true },
  sequence: { type: Number, required: true },
  requestId: { type: String, required: true },
  question: { type: String, required: true },
  evidence: [String],
  goal: String,
  tool: { type: String, required: true },
  status: { type: String, enum: ['pending', 'done', 'failed'], default: 'pending' },
  answer: mongoose.Schema.Types.Mixed,
  error: String,
}, { timestamps: true })

schema.index({ owner: 1, chat: 1, sequence: 1 }, { unique: true })
schema.index({ owner: 1, requestId: 1 }, { unique: true })
export default mongoose.model('AdvisorTurn', schema)
