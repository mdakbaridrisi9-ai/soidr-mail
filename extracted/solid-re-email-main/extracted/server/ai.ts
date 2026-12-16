import { GoogleGenAI } from '@google/genai';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isGeminiConfigured(): boolean {
  return Boolean(getGeminiClient());
}

export async function generateSmartReplies(subject: string, bodyText: string, senderName: string): Promise<string[]> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction:
      'Generate exactly 3 concise, natural email reply suggestions tailored to the incoming message. Keep each under 25 words.',
    input: `Sender: ${senderName}\nSubject: ${subject}\nMessage:\n${bodyText.slice(0, 4000)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          replies: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['replies'],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text || '{"replies":[]}') as { replies?: string[] };
  return (parsed.replies || []).slice(0, 3);
}

export async function summarizeEmail(subject: string, bodyText: string): Promise<{ summary: string; actionItems: string[] }> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction:
      'Summarize the email clearly in 2-3 sentences and extract concrete action items if any exist.',
    input: `Subject: ${subject}\n\n${bodyText.slice(0, 8000)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          actionItems: {
            type: 'array',
            items: { type: 'string' },
          },
        },
        required: ['summary', 'actionItems'],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text || '{"summary":"","actionItems":[]}') as {
    summary?: string;
    actionItems?: string[];
  };
  return {
    summary: parsed.summary || '',
    actionItems: parsed.actionItems || [],
  };
}

export async function transformEmailDraft(params: {
  action: 'grammar' | 'write' | 'translate' | 'tone';
  text: string;
  subject?: string;
  targetLanguage?: string;
  tone?: string;
  prompt?: string;
}): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  let systemInstruction = 'You are an expert email writing assistant. Return only the polished email body text without extra commentary.';
  let input = params.text;

  if (params.action === 'grammar') {
    systemInstruction =
      'Correct all grammar, spelling, and punctuation errors in this email while preserving the sender’s meaning and voice. Return only the corrected text.';
  } else if (params.action === 'write') {
    systemInstruction =
      'Draft a clear, well-structured email body based on the user’s instructions and subject. Return only the email body.';
    input = `Subject: ${params.subject || ''}\nInstructions: ${params.prompt || params.text}\nExisting draft:\n${params.text}`;
  } else if (params.action === 'translate') {
    const lang = params.targetLanguage || 'Hindi';
    systemInstruction = `Translate this email accurately into ${lang} while preserving formatting and tone. Return only the translated text.`;
  } else if (params.action === 'tone') {
    const tone = params.tone || 'professional';
    systemInstruction = `Rewrite this email with a ${tone} tone while keeping all facts intact. Return only the rewritten email body.`;
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction: systemInstruction,
    input: input.slice(0, 8000),
    store: false,
  });

  return (interaction.output_text || '').trim();
}

export async function analyzePhishingAndPriority(params: {
  fromAddress: string;
  subject: string;
  bodyText: string;
}): Promise<{
  phishingRisk: 'low' | 'medium' | 'high';
  phishingReason: string;
  priority: 'primary' | 'updates' | 'promotions' | 'social' | 'forums';
  isUrgent: boolean;
}> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_NOT_CONFIGURED');
  }

  const interaction = await ai.interactions.create({
    model: 'gemini-4-hydrogen',
    system_instruction:
      'Analyze this email for phishing indicators (spoofing, urgent credential requests, suspicious links) and classify its category and urgency.',
    input: `From: ${params.fromAddress}\nSubject: ${params.subject}\nBody:\n${params.bodyText.slice(0, 6000)}`,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          phishingRisk: { type: 'string', enum: ['low', 'medium', 'high'] },
          phishingReason: { type: 'string' },
          priority: {
            type: 'string',
            enum: ['primary', 'updates', 'promotions', 'social', 'forums'],
          },
          isUrgent: { type: 'boolean' },
        },
        required: ['phishingRisk', 'phishingReason', 'priority', 'isUrgent'],
      },
    },
  });

  const parsed = JSON.parse(interaction.output_text || '{}') as {
    phishingRisk?: 'low' | 'medium' | 'high';
    phishingReason?: string;
    priority?: 'primary' | 'updates' | 'promotions' | 'social' | 'forums';
    isUrgent?: boolean;
  };

  return {
    phishingRisk: parsed.phishingRisk || 'low',
    phishingReason: parsed.phishingReason || 'No suspicious indicators detected.',
    priority: parsed.priority || 'primary',
    isUrgent: Boolean(parsed.isUrgent),
  };
}
