import {
  useCallback,
  useEffect,
  useId,
  useState,
  type ComponentProps,
  type FormEvent,
} from "react";
import { Info, Palette, PlugZap, Type, UserRound, X } from "@/icons.tsx";
import { keyProviders, type KeyProvider, type SavedEndpoint } from "@shared/providers.ts";
import { creditsToUsd, formatCredits } from "@shared/tripo.ts";
import type { UserProfile } from "@shared/user-profile.ts";
import { errorMessage, useEndpointModels, type EndpointModels } from "./endpoint-models.ts";
import { Modal } from "./modal.tsx";
import { connectionLogos, modelProviderLogos } from "./provider-logos.tsx";
import { ShortcutList } from "./shortcut-list.tsx";
import type { Theme } from "./theme.ts";
import { useTripoBalance } from "./tripo-balance.ts";
import "./settings-dialog.css";

export type ProviderStatus = Awaited<ReturnType<typeof window.catkit.providerStatus>>;
export type SettingsSection = "appearance" | "connections" | "shortcuts" | "profile" | "about";

export const blenderDownload = "https://www.blender.org/download/";

/** Poll connection status for the settings, the title bar and the chat model picker. */
export function useProviderStatus(): [ProviderStatus, () => Promise<void>] {
  const [providers, setProviders] = useState<ProviderStatus>({
    anthropic: false,
    openrouter: false,
    opencodeGo: false,
    tripo: false,
    blender: false,
    codex: false,
    endpoints: [],
  });
  const refresh = useCallback(async () => {
    try {
      const next = await window.catkit.providerStatus();
      // An unchanged status keeps its object, so the poll doesn't re-render the whole app.
      setProviders((current) =>
        JSON.stringify(current) === JSON.stringify(next) ? current : next,
      );
    } catch {
      // Keep the last known status.
    }
  }, []);
  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(interval);
  }, [refresh]);
  return [providers, refresh];
}

const keyDescriptions: Record<KeyProvider, string> = {
  anthropic:
    "Chat with Claude Opus, Sonnet, Fable and Haiku. Requests are billed to your Anthropic API account.",
  openrouter: "Generates concept images. You’ll approve each paid request.",
  opencodeGo: "Chat with Kimi, Qwen, MiMo and GLM models. Usage counts toward your Go plan limits.",
  tripo:
    "Generates and processes 3D models from text or images. You’ll approve each paid task; credits cost $0.01.",
};

const sections: Array<{ id: SettingsSection; label: string; icon: typeof PlugZap }> = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "connections", label: "Connections", icon: PlugZap },
  { id: "shortcuts", label: "Shortcuts", icon: Type },
  { id: "profile", label: "Profile", icon: UserRound },
  { id: "about", label: "About", icon: Info },
];

/** Work CatKit builds on or fetches for the user. Poly Haven asks apps that surface its assets to say so. */
const credits: Array<{ name: string; url: string; note: string }> = [
  {
    name: "Poly Haven",
    url: "https://polyhaven.com",
    note: "CC0 textures and HDRIs the agent can search and download.",
  },
  {
    name: "Blender",
    url: "https://www.blender.org",
    note: "Builds, bakes and exports every model.",
  },
  { name: "three.js", url: "https://threejs.org", note: "Draws the viewport and the playground." },
];

export function SettingsDialog({
  section: initialSection,
  providers,
  onProvidersChanged,
  theme,
  onTheme,
  onClose,
}: {
  section: SettingsSection;
  providers: ProviderStatus;
  onProvidersChanged(): Promise<void>;
  theme: Theme;
  onTheme(theme: Theme): void;
  onClose(): void;
}) {
  const [section, setSection] = useState(initialSection);
  return (
    <Modal label="Settings" className="settings-modal" onClose={onClose}>
      <nav className="settings-nav" aria-label="Settings sections">
        <h2>Settings</h2>
        {sections.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={section === id ? "page" : undefined}
            onClick={() => setSection(id)}
          >
            <Icon size={15} aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>
      <div className="settings-page">
        <button
          type="button"
          className="release-close"
          aria-label="Close settings"
          title="Close"
          onClick={onClose}
        >
          <X size={18} />
        </button>
        {section === "connections" ? (
          <ConnectionSettings providers={providers} onChanged={onProvidersChanged} />
        ) : section === "appearance" ? (
          <section aria-labelledby="settings-appearance-title">
            <h3 id="settings-appearance-title">Appearance</h3>
            <p className="settings-intro">
              The theme applies to all your packs. It doesn’t affect your renders.
            </p>
            <div className="settings-themes" role="radiogroup" aria-label="Theme">
              {(["dark", "light"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  className={`settings-theme theme-${value}`}
                  onClick={() => onTheme(value)}
                >
                  <span className="settings-theme-preview" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  {value === "dark" ? "Dark" : "Light"}
                </button>
              ))}
            </div>
          </section>
        ) : section === "about" ? (
          <section aria-labelledby="settings-about-title">
            <h3 id="settings-about-title">About</h3>
            <p className="settings-intro">
              CatKit is a local studio where you and your agents make 3D asset packs.
            </p>
            <h4 className="settings-credits-title">Credits</h4>
            <ul className="settings-credits">
              {credits.map(({ name, url, note }) => (
                <li key={name}>
                  <a href={url} target="_blank" rel="noreferrer">
                    {name}
                  </a>
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : section === "shortcuts" ? (
          <section aria-labelledby="settings-shortcuts-title">
            <h3 id="settings-shortcuts-title">Shortcuts</h3>
            <p className="settings-intro">
              Viewport keys work while the viewport has focus; the rest work anywhere except while
              typing.
            </p>
            <ShortcutList />
          </section>
        ) : (
          <ProfileSettings onSaved={onClose} />
        )}
      </div>
    </Modal>
  );
}

function ConnectionSettings({
  providers,
  onChanged,
}: {
  providers: ProviderStatus;
  onChanged(): Promise<void>;
}) {
  const [openError, setOpenError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [reads, setReads] = useState(0);
  const answers = useEndpointModels(providers.endpoints, reads);
  const refresh = async () => {
    await onChanged();
    setReads((count) => count + 1);
  };

  return (
    <section aria-labelledby="settings-connections-title">
      <h3 id="settings-connections-title">Connections</h3>
      <p className="settings-intro">
        Keys are saved on this computer. ChatGPT models use your Codex login.
      </p>
      <ul className="settings-connections">
        <li>
          <span className="settings-connection-logo">
            <img src={modelProviderLogos.codex} alt="" draggable={false} />
          </span>
          <ConnectionHeading
            name="Codex"
            connected={providers.codex}
            status={providers.codex ? "Signed in" : "Not signed in"}
          />
          <p>ChatGPT models through your Codex login.</p>
        </li>
        {(Object.keys(keyProviders) as KeyProvider[]).map((provider) => (
          <KeyConnection
            key={provider}
            provider={provider}
            connected={providers[provider]}
            onChanged={onChanged}
          />
        ))}
        {providers.endpoints.map((endpoint) => (
          <EndpointConnection
            key={endpoint.name}
            endpoint={endpoint}
            answer={answers[endpoint.name]}
            onChanged={refresh}
          />
        ))}
        <li>
          <ConnectionLogo src={modelProviderLogos.endpoint} />
          <div className="settings-connection-heading">
            <strong>Your own model server</strong>
          </div>
          <p>
            Ollama, LM Studio, llama.cpp or any other OpenAI-compatible server, on this computer or
            elsewhere. CatKit hasn’t tested their models: building needs one with vision and tool
            calling.
          </p>
          {adding ? (
            <EndpointForm onDone={() => setAdding(false)} onChanged={refresh} />
          ) : (
            <div className="settings-actions">
              <button type="button" className="small-button" onClick={() => setAdding(true)}>
                Add server…
              </button>
            </div>
          )}
        </li>
        <li>
          <ConnectionLogo src={connectionLogos.blender} />
          <ConnectionHeading
            name="Blender"
            connected={providers.blender}
            status={providers.blender ? "Found" : "Not found"}
          />
          <p>
            Builds, inspects and renders models. CatKit starts its own, without a window, when there
            is work. Open Blender to look at or edit models yourself.
          </p>
          <div className="settings-actions">
            {providers.blender ? (
              <button
                type="button"
                className="small-button"
                onClick={() => {
                  setOpenError(null);
                  window.catkit.openBlender().catch((cause) => setOpenError(errorMessage(cause)));
                }}
              >
                Open Blender
              </button>
            ) : (
              <a className="small-button" href={blenderDownload} target="_blank" rel="noreferrer">
                Get Blender
              </a>
            )}
          </div>
          {openError && (
            <p className="modal-error" role="alert">
              {openError}
            </p>
          )}
        </li>
      </ul>
    </section>
  );
}

function ConnectionLogo({ src }: { src: string }) {
  return (
    <span className="settings-connection-logo">
      <img src={src} alt="" draggable={false} />
    </span>
  );
}

function ConnectionHeading({
  name,
  connected,
  status,
}: {
  name: string;
  connected: boolean;
  status?: string | undefined;
}) {
  return (
    <div className="settings-connection-heading">
      <strong>{name}</strong>
      <span className="status-light" data-status={connected ? "ready" : "idle"}>
        {status ?? (connected ? "Connected" : "Not connected")}
      </span>
    </div>
  );
}

function KeyConnection({
  provider,
  connected,
  onChanged,
}: {
  provider: KeyProvider;
  connected: boolean;
  onChanged(): Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { name } = keyProviders[provider];
  const [balance] = useTripoBalance(provider === "tripo" && connected);

  async function saveKey(key: string): Promise<void> {
    setSaving(true);
    setError(null);
    try {
      await window.catkit.setProviderKey(provider, key);
      await onChanged();
      setDraft("");
      setEditing(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li>
      <ConnectionLogo src={connectionLogos[provider]} />
      <ConnectionHeading name={name} connected={connected} />
      <p>{keyDescriptions[provider]}</p>
      {provider === "tripo" && connected && (
        <p className="settings-balance">
          {balance.status === "loading" ? (
            "Checking balance…"
          ) : balance.status === "unavailable" ? (
            `Couldn’t read the balance${balance.error ? `: ${balance.error}` : "."}`
          ) : (
            <>
              <b>{formatCredits(balance.balance.balance)}</b> left (≈ $
              {creditsToUsd(balance.balance.balance).toFixed(2)})
              {balance.balance.frozen > 0 &&
                ` · ${formatCredits(balance.balance.frozen)} held by running tasks`}
            </>
          )}
        </p>
      )}
      {editing ? (
        <form
          className="settings-key-form"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void saveKey(draft.trim());
          }}
        >
          <input
            aria-label={`${name} API key`}
            autoFocus
            type="password"
            autoComplete="off"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Paste API key"
            disabled={saving}
          />
          <button
            type="button"
            className="small-button"
            onClick={() => {
              setEditing(false);
              setError(null);
            }}
            disabled={saving}
          >
            Cancel
          </button>
          <button className="small-button primary-button" disabled={!draft.trim() || saving}>
            Save
          </button>
        </form>
      ) : (
        <div className="settings-actions">
          <button
            type="button"
            className="small-button"
            onClick={() => {
              setDraft("");
              setEditing(true);
            }}
          >
            {connected ? "Replace key" : "Add key"}
          </button>
          {connected && (
            <button
              type="button"
              className="small-button"
              onClick={() => void saveKey("")}
              disabled={saving}
            >
              Disconnect
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="modal-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/** A model server the person added: whether it answers, and how to change or remove it. */
function EndpointConnection({
  endpoint: { name, baseUrl, hasKey },
  answer,
  onChanged,
}: {
  endpoint: SavedEndpoint;
  answer: EndpointModels | undefined;
  onChanged(): Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = answer?.models?.length;
  return (
    <li>
      <ConnectionLogo src={modelProviderLogos.endpoint} />
      <ConnectionHeading
        name={name}
        connected={count !== undefined}
        status={
          count !== undefined
            ? `${count} ${count === 1 ? "model" : "models"}`
            : answer
              ? "Not connected"
              : "Checking…"
        }
      />
      <p className="settings-address">{baseUrl}</p>
      {editing ? (
        <EndpointForm
          endpoint={{ name, baseUrl, hasKey }}
          onDone={() => setEditing(false)}
          onChanged={onChanged}
        />
      ) : (
        <div className="settings-actions">
          <button type="button" className="small-button" onClick={() => setEditing(true)}>
            Edit
          </button>
          <button
            type="button"
            className="small-button"
            onClick={() => {
              setError(null);
              window.catkit
                .saveEndpoint(name, null)
                .then(onChanged)
                .catch((cause) => setError(errorMessage(cause)));
            }}
          >
            Remove
          </button>
        </div>
      )}
      {(error ?? answer?.error) && (
        <p className="modal-error" role="alert">
          {error ?? answer?.error}
        </p>
      )}
    </li>
  );
}

/** The name, address and key of a model server: a new one, or `endpoint` to change. */
function EndpointForm({
  endpoint,
  onDone,
  onChanged,
}: {
  endpoint?: SavedEndpoint;
  onDone(): void;
  onChanged(): Promise<void>;
}) {
  const [name, setName] = useState(endpoint?.name ?? "");
  const [address, setAddress] = useState(endpoint?.baseUrl ?? "");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const field = (
    label: string,
    value: string,
    change: (value: string) => void,
    props: ComponentProps<"input">,
  ) => (
    <>
      <label htmlFor={`${id}-${label}`}>{label}</label>
      <input
        id={`${id}-${label}`}
        autoComplete="off"
        spellCheck={false}
        disabled={saving}
        value={value}
        onChange={(event) => change(event.target.value)}
        {...props}
      />
    </>
  );
  return (
    <form
      className="settings-endpoint-form"
      onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        setError(null);
        window.catkit
          .saveEndpoint(name, address, key)
          .then(onChanged)
          .then(onDone)
          .catch((cause) => {
            setError(errorMessage(cause));
            setSaving(false);
          });
      }}
    >
      {!endpoint && field("Name", name, setName, { placeholder: "ollama", autoFocus: true })}
      {field("Address", address, setAddress, {
        placeholder: "http://localhost:11434/v1",
        autoFocus: !!endpoint,
      })}
      {field("API key", key, setKey, {
        type: "password",
        placeholder: endpoint?.hasKey ? "Saved; type to replace it" : "Only if it asks for one",
      })}
      <div className="settings-actions">
        <button type="button" className="small-button" onClick={onDone} disabled={saving}>
          Cancel
        </button>
        <button
          className="small-button primary-button"
          disabled={!name.trim() || !address.trim() || saving}
        >
          Save
        </button>
      </div>
      {error && (
        <p className="modal-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

const profileFields: Array<{
  field: keyof UserProfile;
  label: string;
  placeholder: string;
  multiline?: boolean;
}> = [
  { field: "name", label: "Name", placeholder: "How you’re credited as author" },
  { field: "website", label: "Website", placeholder: "https://…" },
  { field: "license", label: "Default license", placeholder: "e.g. CC0" },
  {
    field: "about",
    label: "About",
    placeholder: "Studio, attribution wishes, anything the agent should know…",
    multiline: true,
  },
];

/** Edits the app-wide profile the agent uses to credit the user's assets. Saving closes Settings. */
function ProfileSettings({ onSaved }: { onSaved(): void }) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void window.catkit
      .getProfile()
      .then(setProfile)
      .catch((cause) => setError(errorMessage(cause)));
  }, []);

  async function save(): Promise<void> {
    if (!profile) return;
    setSaving(true);
    setError(null);
    try {
      await window.catkit.saveProfile(profile);
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
      setSaving(false);
    }
  }

  return (
    <form
      aria-labelledby="settings-profile-title"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3 id="settings-profile-title">Profile</h3>
      <p className="settings-intro">
        The agent uses these details to fill in the provenance of assets you make.
      </p>
      <div className="profile-fields">
        {profileFields.map(({ field, label, placeholder, multiline }) => {
          const props = {
            id: `profile-${field}`,
            value: profile?.[field] ?? "",
            placeholder,
            disabled: !profile || saving,
            onChange: (event: { currentTarget: { value: string } }) => {
              const value = event.currentTarget.value;
              setProfile((current) => ({ ...current, [field]: value }));
            },
          };
          return (
            <div key={field}>
              <label htmlFor={props.id}>{label}</label>
              {multiline ? <textarea rows={4} {...props} /> : <input type="text" {...props} />}
            </div>
          );
        })}
      </div>
      {error && (
        <p className="modal-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button className="primary-button" type="submit" disabled={!profile || saving}>
          Save profile
        </button>
      </div>
    </form>
  );
}
