import { wrapLanguageModel, type LanguageModel } from "ai";
import { isTestedModel } from "../../src/shared/models.ts";

type Failure = { statusCode?: number; responseBody?: string; message?: string };

/** The provider's own words. Servers wrap them differently, and the SDK knows only OpenAI's way. */
function providerSaid({ responseBody, message = "" }: Failure): string {
  try {
    const body = JSON.parse(responseBody ?? "") as Record<string, unknown>;
    const error = (body.error ?? body) as string | { message?: unknown; detail?: unknown };
    const said = typeof error === "string" ? error : (error.message ?? error.detail);
    if (typeof said === "string" && said) return said;
  } catch {
    // Not JSON: the text itself, or the SDK's summary.
  }
  return responseBody?.trim().slice(0, 300) || message;
}

/** Refusals of images or tools, as Ollama, llama.cpp, LM Studio, vLLM and the hosted providers word them. */
const refusesWork = (said: string) =>
  /\b(?:tools?|tool[_ -]choice|functions?|images?|image_url|vision|multi-?modal|mmproj|jinja)\b/i.test(
    said,
  ) &&
  /support|requires?|enable|not (?:a )?multi-?modal|at most 0|mmproj|--jinja|no endpoints found|invalid content type/i.test(
    said,
  );

function explained(id: string, error: unknown): unknown {
  const failure = error as Failure | undefined;
  if (typeof failure?.statusCode !== "number") return error;
  const said = providerSaid(failure);
  if (refusesWork(said))
    return new Error(
      `${id} can’t do this work. Building and reviewing need a model with vision and tool calling; its provider answered “${said}”. Choose another model.`,
    );
  if (failure.statusCode === 404)
    return new Error(
      `${id} wasn’t found. Check the model’s name; its provider answered “${said}”.`,
    );
  failure.message = said;
  return error;
}

/** `model`, saying what is wrong when its provider turns down one CatKit isn't tested with. */
export function withRefusalsExplained(id: string, model: LanguageModel): LanguageModel {
  if (isTestedModel(id)) return model;
  const explain = async <T>(call: () => PromiseLike<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw explained(id, error);
    }
  };
  return wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware: {
      wrapGenerate: ({ doGenerate }) => explain(doGenerate),
      wrapStream: ({ doStream }) => explain(doStream),
    },
  });
}
