export type ProviderAuthMethod = 'subscription' | 'api_key' | 'oauth' | 'local';

export interface ProviderStatus {
  id: string;
  label: string;
  authMethod: ProviderAuthMethod;
  baseUrl: string | null;
  cliBin: string | null;
  secretName: string | null;
  envVar: string | null;
  loginCommand: string | null;
  modelHint: string | null;
  enabled: boolean;
  custom: boolean;
  cliInstalled: boolean;
  vaultKeyPresent: boolean;
  envVarPresent: boolean;
  authFilePresent: boolean;
  ready: boolean;
  statusSummary: string;
}

export const PREVIEW_PROVIDERS: ProviderStatus[] = [
  {
    id: 'claude-sub',
    label: 'Claude (Subscription)',
    authMethod: 'subscription',
    baseUrl: null,
    cliBin: 'claude',
    secretName: null,
    envVar: 'ANTHROPIC_API_KEY',
    loginCommand: 'claude auth login',
    modelHint: 'claude-sonnet-4',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Check inside desktop app',
  },
  {
    id: 'codex-sub',
    label: 'Codex / ChatGPT (Subscription)',
    authMethod: 'subscription',
    baseUrl: null,
    cliBin: 'codex',
    secretName: null,
    envVar: 'OPENAI_API_KEY',
    loginCommand: 'codex login',
    modelHint: 'gpt-5',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Check inside desktop app',
  },
  {
    id: 'gemini-sub',
    label: 'Gemini CLI (OAuth)',
    authMethod: 'oauth',
    baseUrl: null,
    cliBin: 'gemini',
    secretName: null,
    envVar: 'GEMINI_API_KEY',
    loginCommand: 'gemini',
    modelHint: 'gemini-2.5-pro',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Check inside desktop app',
  },
  {
    id: 'opencode-sub',
    label: 'OpenCode (Subscription / Go)',
    authMethod: 'subscription',
    baseUrl: null,
    cliBin: 'opencode',
    secretName: null,
    envVar: null,
    loginCommand: 'opencode auth login',
    modelHint: 'opencode-go/kimi-k3',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Check inside desktop app',
  },
  {
    id: 'anthropic-api',
    label: 'Anthropic API',
    authMethod: 'api_key',
    baseUrl: 'https://api.anthropic.com',
    cliBin: null,
    secretName: 'anthropic_api_key',
    envVar: 'ANTHROPIC_API_KEY',
    loginCommand: null,
    modelHint: 'claude-sonnet-4',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop Vault required',
  },
  {
    id: 'openai-api',
    label: 'OpenAI API',
    authMethod: 'api_key',
    baseUrl: 'https://api.openai.com/v1',
    cliBin: null,
    secretName: 'openai_api_key',
    envVar: 'OPENAI_API_KEY',
    loginCommand: null,
    modelHint: 'gpt-4.1',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop Vault required',
  },
  {
    id: 'gemini-api',
    label: 'Google Gemini API',
    authMethod: 'api_key',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    cliBin: null,
    secretName: 'gemini_api_key',
    envVar: 'GEMINI_API_KEY',
    loginCommand: null,
    modelHint: 'gemini-2.5-flash',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop Vault required',
  },
  {
    id: 'openrouter-api',
    label: 'OpenRouter API',
    authMethod: 'api_key',
    baseUrl: 'https://openrouter.ai/api/v1',
    cliBin: null,
    secretName: 'openrouter_api_key',
    envVar: 'OPENROUTER_API_KEY',
    loginCommand: null,
    modelHint: 'anthropic/claude-sonnet-4',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop Vault required',
  },
  {
    id: 'chutes-api',
    label: 'Chutes AI',
    authMethod: 'api_key',
    baseUrl: 'https://llm.chutes.ai/v1',
    cliBin: null,
    secretName: 'chutes_api_key',
    envVar: 'CHUTES_API_KEY',
    loginCommand: null,
    modelHint: 'deepseek-ai/DeepSeek-V3',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop Vault required',
  },
  {
    id: 'ollama-local',
    label: 'Ollama (Local)',
    authMethod: 'local',
    baseUrl: 'http://127.0.0.1:11434/v1',
    cliBin: 'ollama',
    secretName: null,
    envVar: null,
    loginCommand: 'ollama serve',
    modelHint: 'llama3.1',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop probe required',
  },
  {
    id: 'lmstudio-local',
    label: 'LM Studio (Local)',
    authMethod: 'local',
    baseUrl: 'http://127.0.0.1:1234/v1',
    cliBin: null,
    secretName: null,
    envVar: null,
    loginCommand: null,
    modelHint: 'local-model',
    enabled: true,
    custom: false,
    cliInstalled: false,
    vaultKeyPresent: false,
    envVarPresent: false,
    authFilePresent: false,
    ready: false,
    statusSummary: 'Desktop probe required',
  },
];

export function groupProviders(items: ProviderStatus[]) {
  return {
    subscriptions: items.filter((p) => p.authMethod === 'subscription' || p.authMethod === 'oauth'),
    apiKeys: items.filter((p) => p.authMethod === 'api_key'),
    local: items.filter((p) => p.authMethod === 'local'),
  };
}

export function methodBadgeLabel(method: ProviderAuthMethod): string {
  switch (method) {
    case 'subscription':
      return 'Subscription CLI';
    case 'oauth':
      return 'OAuth CLI';
    case 'api_key':
      return 'API key (Vault)';
    case 'local':
      return 'Local (No key)';
  }
}
