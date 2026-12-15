import type { KeyProvider } from "@shared/providers.ts";
import type { ConductorProvider } from "@shared/models.ts";
import anthropic from "@/assets/anthropic-glyph.svg";
import blender from "@/assets/blender-glyph.svg";
import claude from "@/assets/claude-glyph.svg";
import openai from "@/assets/openai-glyph.svg";
import opencode from "@/assets/opencode-glyph.svg";
import openrouter from "@/assets/openrouter-glyph-grape.svg";
import plugin from "@/assets/spectrum-icons/Plugin.svg";
import tripo from "@/assets/tripo-glyph.svg";
import "./provider-logos.css";

// The providers' own marks; sources are in THIRD_PARTY_NOTICES.md.
export const connectionLogos: Record<KeyProvider | "blender", string> = {
  anthropic,
  openrouter,
  opencodeGo: opencode,
  tripo,
  blender,
};

export const modelProviderLogos: Record<ConductorProvider, string> = {
  codex: openai,
  anthropic: claude,
  "opencode-go": opencode,
  endpoint: plugin,
};

/** A model's provider beside its name; `name` says it where the name doesn't. */
export function ProviderLogo({
  provider,
  name = "",
}: {
  provider: ConductorProvider;
  name?: string;
}) {
  return (
    <img
      src={modelProviderLogos[provider]}
      className={`provider-logo provider-${provider}`}
      alt={name}
      draggable={false}
    />
  );
}
