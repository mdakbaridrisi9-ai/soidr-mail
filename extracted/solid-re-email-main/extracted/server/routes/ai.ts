import { Router } from 'express';
import {
  analyzePhishingAndPriority,
  generateSmartReplies,
  isGeminiConfigured,
  summarizeEmail,
  transformEmailDraft,
} from '../ai.ts';
import { db, toBool } from '../db.ts';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.ts';

const router = Router();
router.use(requireAuth);

async function ensureAiEnabled(userId: number): Promise<{ ok: boolean; status?: number; error?: string }> {
  if (!isGeminiConfigured()) {
    return {
      ok: false,
      status: 503,
      error: 'AI Smart Features require GEMINI_API_KEY in server secrets.',
    };
  }
  const sRes = await db.query<{ ai_enabled: unknown }>('SELECT ai_enabled FROM user_settings WHERE user_id = $1', [
    userId,
  ]);
  if (sRes.rows[0] && !toBool(sRes.rows[0].ai_enabled)) {
    return {
      ok: false,
      status: 403,
      error: 'AI Smart Features are disabled in your Settings.',
    };
  }
  return { ok: true };
}

router.post('/smart-reply', async (req: AuthenticatedRequest, res) => {
  const gate = await ensureAiEnabled(req.auth!.userId);
  if (!gate.ok) {
    res.status(gate.status!).json({ error: gate.error });
    return;
  }

  const { subject, bodyText, senderName } = (req.body || {}) as {
    subject?: string;
    bodyText?: string;
    senderName?: string;
  };
  if (!bodyText?.trim()) {
    res.status(400).json({ error: 'Email content is required for smart replies.' });
    return;
  }

  try {
    const replies = await generateSmartReplies(subject || '', bodyText, senderName || 'Sender');
    res.json({ replies });
  } catch (err) {
    console.error('AI smart reply error:', err);
    res.status(502).json({ error: 'Failed to generate smart replies from AI service.' });
  }
});

router.post('/summarize', async (req: AuthenticatedRequest, res) => {
  const gate = await ensureAiEnabled(req.auth!.userId);
  if (!gate.ok) {
    res.status(gate.status!).json({ error: gate.error });
    return;
  }

  const { subject, bodyText } = (req.body || {}) as { subject?: string; bodyText?: string };
  if (!bodyText?.trim()) {
    res.status(400).json({ error: 'Email content is required to summarize.' });
    return;
  }

  try {
    const result = await summarizeEmail(subject || '', bodyText);
    res.json(result);
  } catch (err) {
    console.error('AI summarize error:', err);
    res.status(502).json({ error: 'Failed to summarize email.' });
  }
});

router.post('/assist', async (req: AuthenticatedRequest, res) => {
  const gate = await ensureAiEnabled(req.auth!.userId);
  if (!gate.ok) {
    res.status(gate.status!).json({ error: gate.error });
    return;
  }

  const { action, text, subject, targetLanguage, tone, prompt } = (req.body || {}) as {
    action?: 'grammar' | 'write' | 'translate' | 'tone';
    text?: string;
    subject?: string;
    targetLanguage?: string;
    tone?: string;
    prompt?: string;
  };

  if (!action || (!text?.trim() && !prompt?.trim())) {
    res.status(400).json({ error: 'Action and text or prompt are required.' });
    return;
  }

  try {
    const resultText = await transformEmailDraft({
      action,
      text: text || '',
      subject,
      targetLanguage,
      tone,
      prompt,
    });
    res.json({ text: resultText });
  } catch (err) {
    console.error('AI assist error:', err);
    res.status(502).json({ error: 'Failed to run AI writing assistant.' });
  }
});

router.post('/analyze', async (req: AuthenticatedRequest, res) => {
  const gate = await ensureAiEnabled(req.auth!.userId);
  if (!gate.ok) {
    res.status(gate.status!).json({ error: gate.error });
    return;
  }

  const { emailId, fromAddress, subject, bodyText } = (req.body || {}) as {
    emailId?: number;
    fromAddress?: string;
    subject?: string;
    bodyText?: string;
  };

  if (!bodyText?.trim()) {
    res.status(400).json({ error: 'Email content is required for analysis.' });
    return;
  }

  try {
    const analysis = await analyzePhishingAndPriority({
      fromAddress: fromAddress || '',
      subject: subject || '',
      bodyText,
    });

    if (emailId) {
      await db.query(
        `UPDATE emails SET ai_priority = $1, ai_phishing_risk = $2, ai_phishing_reason = $3
         WHERE id = $4 AND owner_user_id = $5`,
        [analysis.priority, analysis.phishingRisk, analysis.phishingReason, emailId, req.auth!.userId]
      );
    }

    res.json(analysis);
  } catch (err) {
    console.error('AI analyze error:', err);
    res.status(502).json({ error: 'Failed to analyze email security and priority.' });
  }
});

export default router;
