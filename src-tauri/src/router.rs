//! Smart Model Router / Gateway (Layer 2).
//!
//! Routes coding-agent tasks across configured provider/model tiers
//! (`fast` -> `balanced` -> `frontier`) based on task complexity, estimated
//! token count, and prior failure count. Automatically skips providers whose
//! circuit breaker is currently `open` in `governor.rs` and returns an ordered
//! fallback chain. Stores secret *names* only — never raw API keys.

use crate::util::{hive_root, read_json_capped, write_json_atomic};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

const MAX_ROUTER_JSON_BYTES: u64 = 512 * 1024;
const MAX_ROUTES: usize = 64;
const OUTPUT_TOKEN_RATIO: f64 = 0.15;

#[derive(Default)]
pub struct RouterLock(pub Mutex<()>);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum ModelTier {
    Fast,
    Balanced,
    Frontier,
}

impl ModelTier {
    pub fn escalate(self) -> Self {
        match self {
            ModelTier::Fast => ModelTier::Balanced,
            ModelTier::Balanced | ModelTier::Frontier => ModelTier::Frontier,
        }
    }

    pub fn fallback_order(self) -> [ModelTier; 3] {
        match self {
            ModelTier::Fast => [ModelTier::Fast, ModelTier::Balanced, ModelTier::Frontier],
            ModelTier::Balanced => [ModelTier::Balanced, ModelTier::Frontier, ModelTier::Fast],
            ModelTier::Frontier => [ModelTier::Frontier, ModelTier::Balanced, ModelTier::Fast],
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteEntry {
    pub id: String,
    pub provider: String,
    pub model: String,
    pub tier: ModelTier,
    pub input_cost_per_m: f64,
    pub output_cost_per_m: f64,
    #[serde(default)]
    pub secret_name: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub priority: u32,
    #[serde(default = "default_context_tokens")]
    pub max_context_tokens: usize,
}

fn default_true() -> bool {
    true
}

fn default_context_tokens() -> usize {
    128_000
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouterConfig {
    pub version: u32,
    pub default_tier: ModelTier,
    pub auto_escalate_after_failures: u32,
    pub routes: Vec<RouteEntry>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RouteRequest {
    pub prompt: String,
    #[serde(default)]
    pub file_count: usize,
    #[serde(default)]
    pub estimated_tokens: usize,
    #[serde(default)]
    pub previous_failures: u32,
    #[serde(default)]
    pub preferred_tier: Option<ModelTier>,
    #[serde(default)]
    pub exclude_providers: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteDecision {
    pub selected: RouteEntry,
    pub requested_tier: ModelTier,
    pub fallback_chain: Vec<String>,
    pub skipped_providers: Vec<String>,
    pub estimated_cost_usd: f64,
    pub escalated: bool,
    pub reason: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CostEstimate {
    pub route_id: String,
    pub input_tokens: usize,
    pub output_tokens: usize,
    pub estimated_cost_usd: f64,
}

pub fn default_router_config() -> RouterConfig {
    RouterConfig {
        version: 1,
        default_tier: ModelTier::Fast,
        auto_escalate_after_failures: 2,
        routes: vec![
            RouteEntry {
                id: "chutes-deepseek-v4.1-flash".to_string(),
                provider: "chutes".to_string(),
                model: "deepseek-v4.1-flash-1214".to_string(),
                tier: ModelTier::Fast,
                input_cost_per_m: 0.35,
                output_cost_per_m: 1.40,
                secret_name: Some("chutes_api_key".to_string()),
                enabled: true,
                priority: 10,
                max_context_tokens: 128_000,
            },
            RouteEntry {
                id: "opencode-free-flash".to_string(),
                provider: "kilocode-api".to_string(),
                model: "kilo-auto/free".to_string(),
                tier: ModelTier::Fast,
                input_cost_per_m: 0.0,
                output_cost_per_m: 0.0,
                secret_name: Some("kilocode_api_key".to_string()),
                enabled: true,
                priority: 20,
                max_context_tokens: 128_000,
            },
            RouteEntry {
                id: "opencode-go-kimi-k3".to_string(),
                provider: "opencode".to_string(),
                model: "opencode-go/kimi-k3".to_string(),
                tier: ModelTier::Balanced,
                input_cost_per_m: 0.60,
                output_cost_per_m: 2.40,
                secret_name: None,
                enabled: true,
                priority: 10,
                max_context_tokens: 200_000,
            },
            RouteEntry {
                id: "gemini-balanced".to_string(),
                provider: "gemini".to_string(),
                model: "gemini-2.5-pro".to_string(),
                tier: ModelTier::Balanced,
                input_cost_per_m: 1.25,
                output_cost_per_m: 5.00,
                secret_name: Some("gemini_api_key".to_string()),
                enabled: true,
                priority: 20,
                max_context_tokens: 1_000_000,
            },
            RouteEntry {
                id: "claude-frontier".to_string(),
                provider: "anthropic".to_string(),
                model: "claude-sonnet-4".to_string(),
                tier: ModelTier::Frontier,
                input_cost_per_m: 3.00,
                output_cost_per_m: 15.00,
                secret_name: Some("anthropic_api_key".to_string()),
                enabled: true,
                priority: 10,
                max_context_tokens: 200_000,
            },
        ],
    }
}

fn valid_id_token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Credential-shaped prefixes that are never a vault key name. Checked
/// case-insensitively on every path (load, route selection, import, write).
const SECRET_NAME_DENYLIST: &[&str] = &[
    "sk-",
    "sk_live_",
    "sk_test_",
    "ghp_",
    "gho_",
    "ghs_",
    "github_pat_",
    "glpat-",
    "akia",
    "aiza",
    "xox",
    "nvapi-",
    "ya29.",
];

/// `secretName` must be a **vault key name**, never a raw credential.
///
/// Every path rejects credential prefixes. The strict form additionally
/// requires a name-like shape (`_` or `.`) and a short length, and is enforced
/// on the write boundaries (`router_config_write`, bundle import) — the only
/// places a pasted key can reach `router.json`. Load/route selection stay on
/// the denylist form so an existing config can never brick routing.
fn valid_secret_name(s: &str, strict: bool) -> bool {
    if !valid_id_token(s) {
        return false;
    }
    let lower = s.to_ascii_lowercase();
    if SECRET_NAME_DENYLIST.iter().any(|p| lower.starts_with(p)) {
        return false;
    }
    if !strict {
        return true;
    }
    s.len() <= 48 && (s.contains('_') || s.contains('.'))
}

pub fn validate_router_config(cfg: &RouterConfig) -> Result<(), String> {
    validate_router_config_inner(cfg, false)
}

/// Strict form for write boundaries — see `valid_secret_name`.
pub fn validate_router_config_strict(cfg: &RouterConfig) -> Result<(), String> {
    validate_router_config_inner(cfg, true)
}

fn validate_router_config_inner(cfg: &RouterConfig, strict_secret_names: bool) -> Result<(), String> {
    if cfg.routes.is_empty() {
        return Err("router config must contain at least one route".to_string());
    }
    if cfg.routes.len() > MAX_ROUTES {
        return Err(format!("router config exceeds max {MAX_ROUTES} routes"));
    }
    let mut seen_ids = HashSet::new();
    for route in &cfg.routes {
        if !valid_id_token(&route.id) {
            return Err(format!("invalid route id: {}", route.id));
        }
        if !seen_ids.insert(route.id.as_str()) {
            return Err(format!("duplicate route id: {}", route.id));
        }
        if route.provider.trim().is_empty() || route.provider.len() > 64 {
            return Err(format!("invalid provider on route {}", route.id));
        }
        if route.model.trim().is_empty() || route.model.len() > 128 {
            return Err(format!("invalid model on route {}", route.id));
        }
        if !route.input_cost_per_m.is_finite()
            || route.input_cost_per_m < 0.0
            || !route.output_cost_per_m.is_finite()
            || route.output_cost_per_m < 0.0
        {
            return Err(format!("invalid cost values on route {}", route.id));
        }
        if let Some(ref secret_name) = route.secret_name {
            if !valid_secret_name(secret_name, strict_secret_names) {
                return Err(format!(
                    "invalid secretName on route {}: must reference a vault key name, not a raw secret",
                    route.id
                ));
            }
        }
    }
    Ok(())
}

pub fn estimate_cost_usd(route: &RouteEntry, input_tokens: usize, output_tokens: usize) -> f64 {
    let input_cost = (input_tokens as f64 / 1_000_000.0) * route.input_cost_per_m;
    let output_cost = (output_tokens as f64 / 1_000_000.0) * route.output_cost_per_m;
    ((input_cost + output_cost) * 1_000_000.0).round() / 1_000_000.0
}

pub fn classify_task_tier(
    prompt: &str,
    file_count: usize,
    estimated_tokens: usize,
    previous_failures: u32,
    auto_escalate_after_failures: u32,
) -> (ModelTier, bool, String) {
    let lower = prompt.to_ascii_lowercase();
    let frontier_keywords = [
        "security",
        "encrypt",
        "cryptograph",
        "threat model",
        "architecture",
        "concurrency",
        "deadlock",
        "race condition",
        "migration",
        "auth",
    ];
    let fast_keywords = [
        "typo",
        "readme",
        "docs",
        "documentation",
        "comment",
        "rename",
        "placeholder",
        "format",
        "changelog",
    ];

    let (mut tier, mut reason) = if file_count >= 10
        || estimated_tokens >= 80_000
        || frontier_keywords.iter().any(|kw| lower.contains(kw))
    {
        (
            ModelTier::Frontier,
            "complex/security/large-context task routed to frontier tier".to_string(),
        )
    } else if (file_count <= 2 && estimated_tokens <= 24_000 && lower.len() <= 280)
        && (fast_keywords.iter().any(|kw| lower.contains(kw)) || file_count <= 1)
    {
        (
            ModelTier::Fast,
            "small bounded task routed to fast/flash tier".to_string(),
        )
    } else {
        (
            ModelTier::Balanced,
            "standard multi-file task routed to balanced tier".to_string(),
        )
    };

    let mut escalated = false;
    let threshold = auto_escalate_after_failures.max(1);
    if previous_failures >= threshold && tier != ModelTier::Frontier {
        tier = tier.escalate();
        escalated = true;
        reason = format!("{reason}; escalated after {previous_failures} failure(s)");
    }
    (tier, escalated, reason)
}

pub fn select_route(
    cfg: &RouterConfig,
    req: &RouteRequest,
    unavailable_providers: &[String],
) -> Result<RouteDecision, String> {
    validate_router_config(cfg)?;
    let (auto_tier, auto_escalated, auto_reason) = classify_task_tier(
        &req.prompt,
        req.file_count,
        req.estimated_tokens,
        req.previous_failures,
        cfg.auto_escalate_after_failures,
    );

    let (requested_tier, escalated, base_reason) = match req.preferred_tier {
        Some(pref) => {
            if req.previous_failures >= cfg.auto_escalate_after_failures.max(1)
                && pref != ModelTier::Frontier
            {
                (
                    pref.escalate(),
                    true,
                    format!(
                        "preferred tier escalated after {} failure(s)",
                        req.previous_failures
                    ),
                )
            } else {
                (pref, false, "caller-specified preferred tier".to_string())
            }
        }
        None => (auto_tier, auto_escalated, auto_reason),
    };

    let mut blocked: HashSet<String> = unavailable_providers
        .iter()
        .chain(req.exclude_providers.iter())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    // Preserve deterministic list of providers actually skipped.
    let mut skipped: Vec<String> = blocked.iter().cloned().collect();
    skipped.sort();

    let health_snapshot = health_store()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    let min_context = req.estimated_tokens;
    let mut candidates: Vec<&RouteEntry> = Vec::new();
    for tier in requested_tier.fallback_order() {
        let mut tier_routes: Vec<&RouteEntry> = cfg
            .routes
            .iter()
            .filter(|r| r.enabled)
            .filter(|r| r.tier == tier)
            .filter(|r| !blocked.contains(&r.provider.to_ascii_lowercase()))
            .filter(|r| min_context == 0 || r.max_context_tokens >= min_context)
            .collect();
        tier_routes.sort_by_key(|r| (route_adaptive_score(r, &health_snapshot), r.id.as_str()));
        candidates.extend(tier_routes);
    }

    // If context filter excluded everything, relax context cap while keeping provider health checks.
    if candidates.is_empty() && min_context > 0 {
        for tier in requested_tier.fallback_order() {
            let mut tier_routes: Vec<&RouteEntry> = cfg
                .routes
                .iter()
                .filter(|r| r.enabled)
                .filter(|r| r.tier == tier)
                .filter(|r| !blocked.contains(&r.provider.to_ascii_lowercase()))
                .collect();
            tier_routes.sort_by_key(|r| (route_adaptive_score(r, &health_snapshot), r.id.as_str()));
            candidates.extend(tier_routes);
        }
    }

    // Keep lint happy if blocked set wasn't mutated after init.
    blocked.shrink_to_fit();

    let selected = candidates
        .first()
        .ok_or_else(|| "no healthy enabled routes available for request".to_string())?
        .to_owned()
        .clone();
    let fallback_chain: Vec<String> = candidates.iter().skip(1).map(|r| r.id.clone()).collect();

    let est_in = if req.estimated_tokens > 0 {
        req.estimated_tokens
    } else {
        4_000
    };
    let est_out = ((est_in as f64) * OUTPUT_TOKEN_RATIO).round() as usize;
    let estimated_cost_usd = estimate_cost_usd(&selected, est_in, est_out);

    let reason = if selected.tier != requested_tier {
        format!(
            "{base_reason}; fell back from {:?} to {:?} because no healthy {:?} route matched",
            requested_tier, selected.tier, requested_tier
        )
    } else {
        base_reason
    };

    Ok(RouteDecision {
        selected,
        requested_tier,
        fallback_chain,
        skipped_providers: skipped,
        estimated_cost_usd,
        escalated,
        reason,
    })
}

fn router_path() -> Result<PathBuf, String> {
    Ok(hive_root()?.join("router.json"))
}

pub fn load_router_config_internal() -> Result<RouterConfig, String> {
    let path = router_path()?;
    let fallback =
        serde_json::to_value(default_router_config()).map_err(|e| format!("serialize err: {e}"))?;
    let val = read_json_capped(&path, MAX_ROUTER_JSON_BYTES, fallback)?;
    if !val.is_object() {
        return Err(format!(
            "Invalid JSON shape in {}: expected object",
            path.display()
        ));
    }
    let cfg: RouterConfig =
        serde_json::from_value(val).map_err(|e| format!("corrupt router.json: {e}"))?;
    validate_router_config(&cfg)?;
    Ok(cfg)
}

/// Budget-aware routing wrapper: refuses new calls when budget is `"exceeded"`,
/// and automatically forces `ModelTier::Fast` when budget is `"warn"` (unless the
/// task is explicitly escalating after repeated failures) to stretch $10 plans.
pub fn route_with_budget_guard(
    cfg: &RouterConfig,
    mut req: RouteRequest,
    budget_status: &str,
    unavailable_providers: &[String],
) -> Result<RouteDecision, String> {
    if budget_status == "exceeded" {
        return Err("routing halted: budget limit exceeded".to_string());
    }
    let budget_throttled = budget_status == "warn"
        && req.previous_failures < cfg.auto_escalate_after_failures.max(1);
    if budget_throttled {
        req.preferred_tier = Some(ModelTier::Fast);
    }
    let mut decision = select_route(cfg, &req, unavailable_providers)?;
    if budget_throttled {
        decision.reason = format!("budget warn: throttled to fast tier ({})", decision.reason);
    }
    Ok(decision)
}

pub fn route_task_internal(req: RouteRequest) -> Result<RouteDecision, String> {
    let cfg = load_router_config_internal()?;
    let open_breakers = crate::governor::open_breaker_ids();
    select_route(&cfg, &req, &open_breakers)
}

#[tauri::command]
pub fn router_config_read(lock: State<'_, RouterLock>) -> Result<RouterConfig, String> {
    let _g = lock.0.lock().map_err(|_| "router lock poisoned")?;
    load_router_config_internal()
}

#[tauri::command]
pub fn router_config_write(
    lock: State<'_, RouterLock>,
    config: RouterConfig,
) -> Result<RouterConfig, String> {
    // Write boundary: enforce the name-like shape, not just the denylist.
    validate_router_config_strict(&config)?;
    let _g = lock.0.lock().map_err(|_| "router lock poisoned")?;
    let path = router_path()?;
    let val: Value = serde_json::to_value(&config).map_err(|e| format!("serialize error: {e}"))?;
    write_json_atomic(&path, &val, MAX_ROUTER_JSON_BYTES)?;
    crate::audit::record_event(
        "router",
        "config_write",
        "user",
        json!({ "routes": config.routes.len() }),
    );
    Ok(config)
}

#[tauri::command]
pub fn router_select_model(
    lock: State<'_, RouterLock>,
    request: RouteRequest,
) -> Result<RouteDecision, String> {
    let _g = lock.0.lock().map_err(|_| "router lock poisoned")?;
    route_task_internal(request)
}

/// Runtime health stats per route ID (in-memory EMA latency + error rate),
/// enabling production-grade adaptive scoring within each `ModelTier`.
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RouteHealthStats {
    pub route_id: String,
    pub calls: u64,
    pub errors: u64,
    pub error_rate_pct: f32,
    pub ema_latency_ms: f64,
}

static ROUTE_HEALTH: std::sync::OnceLock<Mutex<std::collections::BTreeMap<String, RouteHealthStats>>> =
    std::sync::OnceLock::new();

fn health_store() -> &'static Mutex<std::collections::BTreeMap<String, RouteHealthStats>> {
    ROUTE_HEALTH.get_or_init(|| Mutex::new(std::collections::BTreeMap::new()))
}

pub fn record_route_outcome_internal(route_id: &str, ok: bool, latency_ms: u64) -> RouteHealthStats {
    let key = route_id.trim().to_string();
    let mut map = match health_store().lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    let entry = map.entry(key.clone()).or_insert_with(|| RouteHealthStats {
        route_id: key,
        ..Default::default()
    });
    entry.calls = entry.calls.saturating_add(1);
    if !ok {
        entry.errors = entry.errors.saturating_add(1);
    }
    entry.error_rate_pct = (entry.errors as f32 / entry.calls as f32) * 100.0;
    let sample = latency_ms as f64;
    entry.ema_latency_ms = if entry.calls == 1 {
        sample
    } else {
        entry.ema_latency_ms * 0.7 + sample * 0.3
    };
    entry.clone()
}

/// Lower score wins: base priority + error-rate penalty + latency penalty.
fn route_adaptive_score(
    route: &RouteEntry,
    stats: &std::collections::BTreeMap<String, RouteHealthStats>,
) -> u64 {
    let base = (route.priority as u64) * 100;
    let Some(s) = stats.get(&route.id) else {
        return base;
    };
    if s.calls == 0 {
        return base;
    }
    let err_penalty = (s.error_rate_pct as u64) * 50;
    let lat_penalty = (s.ema_latency_ms as u64) / 20;
    base + err_penalty + lat_penalty
}

#[tauri::command]
pub fn router_record_outcome(
    route_id: String,
    ok: bool,
    latency_ms: u64,
) -> Result<RouteHealthStats, String> {
    if !valid_id_token(&route_id) {
        return Err("invalid route_id".to_string());
    }
    Ok(record_route_outcome_internal(&route_id, ok, latency_ms))
}

#[tauri::command]
pub fn router_health_stats() -> Vec<RouteHealthStats> {
    let map = match health_store().lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    map.values().cloned().collect()
}

#[tauri::command]
pub fn router_estimate_cost(
    lock: State<'_, RouterLock>,
    route_id: String,
    input_tokens: usize,
    output_tokens: usize,
) -> Result<CostEstimate, String> {
    let _g = lock.0.lock().map_err(|_| "router lock poisoned")?;
    let cfg = load_router_config_internal()?;
    let route = cfg
        .routes
        .iter()
        .find(|r| r.id == route_id)
        .ok_or_else(|| format!("route not found: {route_id}"))?;
    Ok(CostEstimate {
        route_id,
        input_tokens,
        output_tokens,
        estimated_cost_usd: estimate_cost_usd(route, input_tokens, output_tokens),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_task_tier_routes_simple_standard_and_security() {
        let (t1, e1, _) = classify_task_tier("Fix typo in README", 1, 2000, 0, 2);
        assert_eq!(t1, ModelTier::Fast);
        assert!(!e1);

        let (t2, e2, _) = classify_task_tier("Add pagination filter to relay screen", 4, 30_000, 0, 2);
        assert_eq!(t2, ModelTier::Balanced);
        assert!(!e2);

        let (t3, e3, _) = classify_task_tier("Audit encryption and race condition", 2, 10_000, 0, 2);
        assert_eq!(t3, ModelTier::Frontier);
        assert!(!e3);

        // Repeated failures escalate fast -> balanced.
        let (t4, e4, _) = classify_task_tier("Fix typo in README", 1, 2000, 2, 2);
        assert_eq!(t4, ModelTier::Balanced);
        assert!(e4);
    }

    #[test]
    fn select_route_skips_open_breaker_provider_and_builds_fallback_chain() {
        let cfg = default_router_config();
        let req = RouteRequest {
            prompt: "Update docs wording".to_string(),
            file_count: 1,
            estimated_tokens: 4000,
            previous_failures: 0,
            preferred_tier: None,
            exclude_providers: vec![],
        };
        let decision = select_route(&cfg, &req, &["chutes".to_string()]).expect("route");
        assert_eq!(decision.selected.provider, "kilocode-api");
        assert!(decision.skipped_providers.contains(&"chutes".to_string()));
        assert!(!decision.fallback_chain.is_empty());
        assert_eq!(decision.estimated_cost_usd, 0.0);
    }

    #[test]
    fn select_route_escalates_and_falls_back_when_all_tier_providers_blocked() {
        let cfg = default_router_config();
        let req = RouteRequest {
            prompt: "Refactor auth threat model".to_string(),
            file_count: 2,
            estimated_tokens: 10_000,
            previous_failures: 0,
            preferred_tier: None,
            exclude_providers: vec!["anthropic".to_string()],
        };
        let decision = select_route(&cfg, &req, &[]).expect("fallback route");
        assert_eq!(decision.requested_tier, ModelTier::Frontier);
        assert_eq!(decision.selected.tier, ModelTier::Balanced);
        assert!(decision.reason.contains("fell back"));
    }

    #[test]
    fn validate_router_config_rejects_raw_secret_and_duplicates() {
        let mut cfg = default_router_config();
        cfg.routes[0].secret_name = Some("sk-live-secret/with/slash".to_string());
        assert!(validate_router_config(&cfg).is_err());

        let mut dup = default_router_config();
        dup.routes[1].id = dup.routes[0].id.clone();
        assert!(validate_router_config(&dup).is_err());

        let mut neg = default_router_config();
        neg.routes[0].input_cost_per_m = -0.1;
        assert!(validate_router_config(&neg).is_err());
    }

    #[test]
    fn secret_name_rejects_raw_credential_shapes_on_every_path() {
        // Shapes a pasted key can take. Each must fail BOTH the denylist form
        // (load / route selection / import) and the strict write form.
        // Deliberately short / lowercase so the denylist is exercised without
        // the strings matching real credential patterns (GitHub push protection).
        let raw_keys = [
            "sk-proj-abc123",
            "sk_live_notarealkey",
            "ghp_shortnotreal",
            "github_pat_shortnotreal",
            "akia_example0000",
            "aiza_example0000",
            "xoxb-abc",
            "nvapi-shortnotreal",
            "ya29.x",
        ];
        for raw in raw_keys {
            let mut cfg = default_router_config();
            cfg.routes[0].secret_name = Some(raw.to_string());
            assert!(
                validate_router_config(&cfg).is_err(),
                "denylist must reject {raw:?}"
            );
            assert!(
                validate_router_config_strict(&cfg).is_err(),
                "strict write must reject {raw:?}"
            );
        }

        // Legacy value with no separator: still loads (never brick routing)…
        let mut legacy = default_router_config();
        legacy.routes[0].secret_name = Some("legacykey".to_string());
        assert!(
            validate_router_config(&legacy).is_ok(),
            "denylist-only path must keep accepting existing configs"
        );
        // …but it cannot be written back through the strict boundary.
        assert!(
            validate_router_config_strict(&legacy).is_err(),
            "strict write must require a name-like shape"
        );

        // Legit vault key names pass both.
        for good in ["chutes_api_key", "gemini_api_key", "my_vault_key.1", "anthropic_api_key"] {
            let mut cfg = default_router_config();
            cfg.routes[0].secret_name = Some(good.to_string());
            assert!(validate_router_config(&cfg).is_ok(), "lenient must accept {good}");
            assert!(validate_router_config_strict(&cfg).is_ok(), "strict must accept {good}");
        }
    }

    #[test]
    fn route_with_budget_guard_throttles_on_warn_and_halts_on_exceeded() {
        let cfg = default_router_config();
        let req = RouteRequest {
            prompt: "Audit encryption architecture".to_string(),
            file_count: 5,
            estimated_tokens: 10_000,
            previous_failures: 0,
            preferred_tier: None,
            exclude_providers: vec![],
        };
        let warn_dec = route_with_budget_guard(&cfg, req.clone(), "warn", &[]).expect("warn route");
        assert_eq!(warn_dec.selected.tier, ModelTier::Fast);
        assert!(warn_dec.reason.contains("budget warn"));

        let err = route_with_budget_guard(&cfg, req, "exceeded", &[])
            .expect_err("exceeded budget must halt");
        assert!(err.contains("exceeded"));
    }

    #[test]
    fn adaptive_route_scoring_prefers_fast_healthy_route() {
        let cfg = default_router_config();
        let fast_a = &cfg.routes[0];
        let fast_b = &cfg.routes[1];
        let mut stats = std::collections::BTreeMap::new();
        stats.insert(
            fast_a.id.clone(),
            RouteHealthStats {
                route_id: fast_a.id.clone(),
                calls: 10,
                errors: 5,
                error_rate_pct: 50.0,
                ema_latency_ms: 4000.0,
            },
        );
        stats.insert(
            fast_b.id.clone(),
            RouteHealthStats {
                route_id: fast_b.id.clone(),
                calls: 10,
                errors: 0,
                error_rate_pct: 0.0,
                ema_latency_ms: 200.0,
            },
        );
        assert!(route_adaptive_score(fast_b, &stats) < route_adaptive_score(fast_a, &stats));
    }

    #[test]
    fn estimate_cost_usd_matches_exact_per_million_math() {
        let cfg = default_router_config();
        let chutes = &cfg.routes[0]; // $0.35 in / $1.40 out
        let cost = estimate_cost_usd(chutes, 1_000_000, 1_000_000);
        assert!((cost - 1.75).abs() < 1e-6);
    }
}
