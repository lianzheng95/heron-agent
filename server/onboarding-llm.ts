/**
 * One cheap model call per follow-up during onboarding.
 *
 * The interview is not a fixed form: after the two core answers it should dig
 * into whatever the person said ("我是程序员" → "习惯什么技术栈"). This module
 * asks the configured model for the next single question and for a durable fact
 * to keep, and returns nothing when no model is available so the caller can fall
 * back to a short script.
 */
import { HeronAgent } from "./harness.js";
import { extractAssistantText, getModels, resolveModel } from "./pi.js";
import { hasProviderEnv } from "./providers.js";
import type { Store } from "./store.js";
import type { ProfileDimension } from "./memory.js";

export interface OnboardingTurn {
  /** Which profile dimension the previous answer belongs to, or "none". */
  dimension: ProfileDimension | "none";
  /** One short durable fact distilled from the answer; empty when nothing is worth keeping. */
  note: string;
  /** The next question, or null when the interview has enough. */
  nextQuestion: string | null;
}

export interface OnboardingAskInput {
  transcript: Array<{ role: "agent" | "user"; text: string }>;
  lastAnswer: string;
  asked: number;
  maxFollowUps: number;
}

const SYSTEM = [
  "你在第一次认识你的主人，目的是让他之后能替你干活。",
  "规则：",
  "- 每次只问一个问题，问题要短、具体、口语化，不要罗列多项。",
  "- 根据他刚才的回答决定下一个问题：他说是程序员就问技术栈，说做产品就问负责的产品，别问通用问题。",
  "- 只问对话里还没有的、且长期有用的事（身份/目标/关注领域/输出偏好/边界）。",
  "- 够了就不要再问：nextQuestion 返回 null。",
  "- 同时把你认为值得长期记住的那一句事实提炼成 note，并给出它属于哪个维度。",
  "- 不知道归哪类就用 none，note 留空。",
  "只输出 JSON，不要解释：",
  '{"dimension":"identity|goals|interests|output|boundaries|none","note":"一句话或空字符串","nextQuestion":"下一个问题或 null"}',
].join("\n");

/**
 * Ask the model for the next onboarding turn. Returns undefined when the model
 * is not configured or the call/parse fails, which means "use the script".
 */
export async function askOnboardingModel(
  store: Store,
  input: OnboardingAskInput,
): Promise<OnboardingTurn | undefined> {
  const settings = store.getSettings();
  if (!store.hasApiKey(settings.provider)) return undefined;
  try {
    const models = getModels();
    const model = resolveModel(models, settings.provider, settings.model);
    if (!hasProviderEnv(settings.provider) && !store.apiKeyFor(settings.provider)) return undefined;

    const agent = new HeronAgent({
      initialState: {
        systemPrompt: SYSTEM,
        model,
        tools: [],
        thinkingLevel: "off",
      },
      streamFn: models.streamSimple.bind(models),
      getApiKey: (provider: string) => store.apiKeyFor(provider),
    });

    let text = "";
    agent.subscribe((event: any) => {
      if (event?.type === "message_end" && event.message?.role === "assistant") {
        text = extractAssistantText(event.message);
      }
    });

    const transcript = input.transcript
      .slice(-12)
      .map((message) => `${message.role === "agent" ? "你" : "他"}：${message.text}`)
      .join("\n");
    const prompt = [
      `已经追问过 ${input.asked} 轮，最多还能追问 ${Math.max(0, input.maxFollowUps - input.asked)} 轮。`,
      "",
      "对话记录：",
      transcript,
      "",
      `他刚才的回答：${input.lastAnswer}`,
    ].join("\n");

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        agent.prompt(prompt),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            agent.abort();
            reject(new Error("onboarding model timeout"));
          }, 20_000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const parsed = parseTurn(text);
    return parsed;
  } catch {
    return undefined;
  }
}

function extractJsonObject(text: string): Record<string, unknown> | undefined {
  // Prefer fenced JSON blocks when the model wraps its reply in markdown.
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    try {
      const parsed = JSON.parse(fenced[1].trim());
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // fall through to balanced scan
    }
  }
  // Scan balanced `{ ... }` spans (respecting strings/escapes) so prose braces like `{身份}` never poison JSON.parse.
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
        } catch {
          // keep scanning subsequent balanced brace spans
        }
        start = -1;
      }
    }
  }
  return undefined;
}

export function parseTurn(text: string): OnboardingTurn | undefined {
  const raw = extractJsonObject(text);
  if (!raw) return undefined;
  const dimension = ["identity", "goals", "interests", "output", "boundaries"].includes(String(raw.dimension))
    ? (String(raw.dimension) as ProfileDimension)
    : "none";
  const note = typeof raw.note === "string" ? raw.note.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  const question = typeof raw.nextQuestion === "string" ? raw.nextQuestion.replace(/\s+/g, " ").trim().slice(0, 200) : null;
  return {
    dimension,
    note,
    nextQuestion: question && question !== "null" ? question : null,
  };
}
