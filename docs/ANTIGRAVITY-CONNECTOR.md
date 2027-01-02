# Architecture : Connecteur Antigravity (`agy` stream-json) pour `inference-connect`

Statut : **Spécification d’architecture (`documented_target`)**  
Date : `2026-12-18`  
Dépôt cible : `/Users/teka/TKProjets/inference-connect`  
Références normatives :
- [ARCHITECTURE.md](./ARCHITECTURE.md) (`IC-0`)
- [src/contracts.ts](../src/contracts.ts)
- [src/sdk.ts](../src/sdk.ts)
- [src/process-activator.ts](../src/process-activator.ts)
- [src/jsonl.ts](../src/jsonl.ts)
- [src/execution-manager.ts](../src/execution-manager.ts)
- [docs/ACP.md](./ACP.md) (`IC-5`)
- [docs/CODEX-APP-SERVER.md](./CODEX-APP-SERVER.md) (`IC-4`)
- [docs/OLLAMA-LIVE-GENERATION.md](./OLLAMA-LIVE-GENERATION.md) (`IC-3G2`)

---

## 1. Objectif et frontières

Permettre à tout consommateur d’`inference-connect` (à commencer par le Mini Chat multi-provider de `Platform/pet-connect` et `inference-ui`) d’exécuter des tours conversationnels en streaming via **Google Antigravity** (`/Users/teka/.local/bin/agy`) tout en respectant intégralement les invariants `IC-0` :

1. **Aucune logique provider dans les applications consommatrices** : `pet-connect` ne connaît ni les flags d’`agy`, ni son format NDJSON, ni ses codes de sortie.
2. **Fail-closed strict** : toute trame inconnue, tronquée, hors limites ou hors séquence fait échouer ou passer l’exécution en `disconnected`, sans jamais inventer un `completed`.
3. **Zéro copie de credentials / tokens** : le connecteur ne lit ni ne copie aucun jeton OAuth. L’authentification repose sur la session locale de l’hôte (`authentication: 'native'`, `billing: 'subscription'`), soumise au `policyGate`.
4. **Aucun fallback silencieux** : si `agy` est absent, non authentifié ou refuse un tour, le connecteur renvoie une erreur explicite ; il ne bascule jamais silencieusement vers Ollama ou un autre provider.
5. **Aucune auto-approbation par défaut** : le flag `--dangerously-skip-permissions` est **strictement interdit** dans la configuration par défaut du connecteur.

---

## 2. Vue d’ensemble de l’architecture

```mermaid
flowchart LR
  Host["Application hôte\n(ex. Pet Connect Main / inference-ui)"] --> EM["ExecutionManager\n(src/execution-manager.ts)"]
  EM --> Gate["policyGate\n(src/policy.ts)"]
  EM --> Reg["ConnectorRegistry\n(src/sdk.ts)"]
  Reg --> Agy["AntigravityConnector\n(src/antigravity.ts)"]
  Agy --> Act["createProcessActivator\n(src/process-activator.ts)"]
  Agy --> Jsonl["readJsonLines\n(src/jsonl.ts)"]
  Act -->|spawn shell:false stdio| CLI["/Users/teka/.local/bin/agy\n--print --input-format stream-json\n--output-format stream-json"]
  CLI -->|stdout NDJSON| Jsonl
  Jsonl --> Map["Décodeur strict\nagy frame -> execution-event/v1"]
  Map --> EM
```

### Positionnement dans la matrice multi-provider d’`inference-connect`

| Connecteur | Transport | Activator | Statut actuel | Reprise de session |
|---|---|---|---|---|
| `ollama` (`src/ollama.ts`) | `http` (`ollama-http`, `:11434`) | `attach` (`borrowed`) | **Qualifié live (`IC-3G2`)** | Historique caller-owned (`ConversationContext`) |
| `antigravity` (`src/antigravity.ts`, **proposé**) | `stdio` (`agy-stream-json`) | `createProcessActivator` (`spawn`, `owned`) | **À construire (`IC-AGY-1..3`)** | Native via `--conversation <id>` (tranche 3) |
| `codex-app-server` (`src/codex-app-server.ts`) | `stdio` (JSON-RPC 2.0) | Fixture-only (`IC-4`) | Fixture validée | Hors slice actuel |
| `acp` (`src/acp.ts`) | `stdio` (ACP v2 JSON-RPC) | Fixture-only (`IC-5`) | Fixture validée | Hors slice actuel |
| `cursor` (`src/cursor.ts`) | `stdio` (`cursor-stream-json`, mode `ask`) | `createProcessActivator` | Tour live vérifié | Native via `--resume <id>` |
| Futur (`vibe`) | `stdio` (`stream-json` / headless) | `createProcessActivator` | Prévu | `--resume` / `--session-id` |

---

## 3. Contrat du connecteur (`connector/v1`)

### 3.1 Descripteur (`ConnectorDescriptor`)

```ts
export const ANTIGRAVITY_DESCRIPTOR: ConnectorDescriptor = Object.freeze({
  schemaVersion: 'connector/v1',
  id: 'antigravity',
  version: '0.1.0',
  ports: Object.freeze([
    'discovery',
    'activation',
    'invocation',
    'events',
    'control',
  ] as const),
});
```

> **Note sur les ports optionnels :**
> - `session` (`read` / `resume`) et `approval` (`decide`) ne sont déclarés **qu’à partir de la tranche qui les implémente réellement** (`createConnectorRegistry()` impose une correspondance exacte entre `descriptor.ports` et `connector.ports`).
> - `usage` reste hors périmètre d’`inference-connect` tant que `agent-observer` (`/v1/quotas`) sert d’autorité locale pour la télémétrie quotas.

### 3.2 Configuration hôte de confiance (`AntigravityConfig`)

Comme pour `createProcessActivator` et `createOllamaConnector`, la configuration est fournie uniquement par l’hôte de confiance (jamais déduite d’un catalogue non fiable ni d’un prompt) :

```ts
export interface AntigravityConfig {
  activationId: string;                 // /^[a-zA-Z0-9._-]{1,128}$/
  executable: string;                   // chemin absolu vérifié, ex. '/Users/teka/.local/bin/agy'
  cwd: string;                          // chemin absolu du workspace autorisé
  env: Readonly<Record<string, string>>; // allowlist explicite (PATH, HOME, LANG, etc.)
  model?: string | null;                // optionnel, transmis via --model si non null
  effort?: 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null;
  mode?: 'plan' | 'accept-edits' | 'auto'; // défaut recommandé pour mini-chat : 'plan' ou lecture seule
  disableSlashCommands?: boolean;       // défaut true pour éviter l’expansion involontaire de skills
  noServer?: boolean;                   // optionnel (--no-server)
  maxFrameBytes?: number;               // défaut 262_144 (borné <= 8_388_608)
  maxPromptBytes?: number;              // défaut 32_768
  turnTimeoutMs?: number;               // défaut 120_000 (borné <= 600_000)
  graceMs?: number;                     // défaut 1_000 (borné 1..10_000)
}
```

### 3.3 Contrat d’activation (`activation/v1`)

```ts
const activation: Activation = {
  schemaVersion: 'activation/v1',
  id: config.activationId,
  connectorId: 'antigravity',
  kind: 'spawn',
  transport: 'stdio',
  protocol: 'agy-stream-json',
  ownership: 'owned',
  lifecycle: 'one-shot', // tranche 1-2 ; 'persistent' optionnel en tranche 3
};
```

#### Arguments CLI construits (fixes, zéro interpolation shell)

Observé dans `agy --help` (`2026-12-18`) :
- `--print`
- `--input-format`, `stream-json`
- `--output-format`, `stream-json`
- Optionnellement `--model`, `<model>` (si `binding.modelId` ou `config.model` est fourni et validé)
- Optionnellement `--effort`, `<effort>` (si `controls.reasoning` mappe vers un niveau d’effort autorisé)
- Optionnellement `--conversation`, `<sessionRef>` (uniquement en tranche `IC-AGY-3` quand `binding.sessionRef` est fourni et validé)
- Optionnellement `--disable-slash-commands` (recommandé `true` par défaut pour les tours de chat simples)

**Interdictions explicites :**
- Jamais `--dangerously-skip-permissions`.
- Jamais le prompt utilisateur dans `argv` (le prompt passe uniquement par `stdin` en NDJSON, conformément au principe de `src/cli-activator.ts` : *« Prompt is stdin data, not a command or argv »*).

---

## 4. Protocole filaire (`agy-stream-json`) & zones à qualifier

> [!IMPORTANT]
> **Séparation `observed` vs `unknown` :**
> Les flags CLI (`--print`, `--input-format stream-json`, `--output-format stream-json`, `--conversation`, `--model`, `--effort`, `--disable-slash-commands`, `--mode`, `--no-server`) sont **observés** via `agy --help`.
> En revanche, le **schéma exact des objets JSON entrants/sortants** de `agy --input-format stream-json --output-format stream-json` n’a **pas encore été capturé** dans cette passe (aucun appel modèle live effectué).

### 4.1 Phase de capture préalable (`IC-AGY-0`, 1 commande de qualification)

Avant d’écrire le décodeur final `src/antigravity-frames.ts`, capturer une trace NDJSON réelle minimale sur une invite contrôlée (`"Reply with the single word ping."`) et figer des fixtures anonymisées dans `tests/fixtures/antigravity/` :

1. Format exact de la ligne d’entrée sur `stdin` (ex. `{ type: 'user', message: { role: 'user', content: '...' } }` ou `{ role: 'user', content: '...' }`).
2. Format exact des événements de sortie :
   - événement d’initialisation / `conversation_id` (utilisé pour remplir `nativeSessionRef` / `nativeTurnRef`) ;
   - deltas de texte assistant (`text_delta`) ;
   - deltas de raisonnement éventuels (`reasoning_delta`) ;
   - événement terminal (`result` / `done` / `error`), `servedModel`, `finishReason`, `usage` ;
   - événements de permission ou d’appel d’outil éventuels.

### 4.2 Mapping normalisé vers `execution-event/v1`

| Trame `agy` (catégorie) | Événement `inference-connect` (`Event`) | Règle fail-closed |
|---|---|---|
| Delta texte assistant | `{ kind: 'text_delta', text }` | Rejeter si `text` non-string ou `> 262_144` octets |
| Delta raisonnement | `{ kind: 'reasoning_delta', text }` | Rejeter si `controls.reasoning === false` |
| Trame finale succès | `{ kind: 'completed', result: GenerationResult }` | Exiger `servedModel` non vide et `finishReason` connu |
| Trame erreur / code retour ≠ 0 | `{ kind: 'failed' }` | Ne jamais convertir en `completed` |
| Annulation confirmée (`control.interrupt`) | `{ kind: 'cancelled' }` | Ne jamais émettre `cancelled` avant confirmation de sortie |
| Fermeture `stdout` sans trame terminale | `{ kind: 'disconnected' }` | L’`ExecutionManager` conserve l’état `disconnected` |
| Appel d’outil / permission non supporté (tranches 1-2) | Échec immédiat (`failed`) | Jamais ignoré silencieusement ni auto-approuvé |

---

## 5. Ports et cycle de vie détaillé

### 5.1 `discovery.inspect(signal)`

- Vérifie que `config.executable` existe et est exécutable (`access(X_OK)` — sans lancer de tour modèle).
- Retourne :
  - `descriptor`: `ANTIGRAVITY_DESCRIPTOR`
  - `capabilityIds`: `['input.text', 'output.text', 'execution.streaming']` (+ `'model.reasoning_effort'` si `--effort` est activé)
  - `reasoningControls`: `{ state: 'known', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' }`
  - `generationModes`: `['chat']`

### 5.2 `activation.activate(a, signal)` & `activation.release(ref)`

- Délègue le spawn sécurisé à **`createProcessActivator`** (`src/process-activator.ts`) :
  - `shell: false`, `windowsHide: true`, environnement fermé (aucun `process.env` hérité en bloc).
  - Un seul process actif par `activationId` à la fois (`pending` / `entries`).
  - `release(ref)` refuse de libérer si le tour n’est pas dans un état terminal (aligné sur `IC-4` / `IC-5`) ou effectue un arrêt propre `SIGTERM` → attente `graceMs` → `SIGKILL`.
  - Si un process refuse de se terminer après `SIGKILL`, le connecteur passe en quarantaine (`quarantined = true`) et refuse toute activation ultérieure.

### 5.3 `invocation.start(request, signal)`

Validations fail-closed avant d’écrire sur `stdin` :
1. `parseInvocation(request)` valide le schéma `invocation/v1`.
2. Vérifier `request.use.authentication === 'native'` et `request.use.purpose === 'agent-task'`.
3. Rejeter explicitement les champs non supportés en tranche 1 (`images`, `embedding`, `tools`, `toolFollowUp`, `outputFormat` non-text, `contextRefs` non vide) afin de ne rien ignorer silencieusement.
4. Valider `Buffer.byteLength(request.prompt, 'utf8') <= maxPromptBytes` et absence de `\0`.
5. Vérifier `binding.connectorId === 'antigravity'` et `binding.activationId === config.activationId`.
6. Écrire la trame NDJSON utilisateur sur `child.stdin` (puis fermer `stdin` en mode `one-shot`), retourner `{ executionId: request.id, nativeTurnRef }`.

### 5.4 `events.events(executionId, afterSequence, signal)`

- Consomme `child.stdout` via `readJsonLines(child.stdout, maxFrameBytes)` (`src/jsonl.ts`).
- Les numéros de séquence commencent à `afterSequence + 1` (l’`ExecutionManager` émet `seq=1 authorizing` puis `seq=2 started`, donc le connecteur démarre à `seq=3`).
- `child.stderr` est drainé dans un tampon borné (ex. `16 KiB`) pour diagnostic d’erreur sans bloquer le pipe OS, et n’est **jamais** injecté dans `text_delta`.
- Si `signal` est annulé côté consommateur, l’itérateur s’arrête proprement ; l’`ExecutionManager` passe le run en `disconnected` sans supposer que le process distant est terminé.

### 5.5 `control.interrupt(executionId, signal)` & `control.reconcile(...)`

- `interrupt` : envoie `SIGTERM` au process enfant `agy` (escalade `SIGKILL` après `graceMs`), émet `{ kind: 'cancel_requested' }` puis `{ kind: 'cancelled' }` uniquement à la fermeture observée du child.
- `reconcile` : vérifie `activator.status(connectionRef)` :
  - `'running'` → `{ kind: 'reconciled', remoteState: 'running' }`
  - `'exited'` avec code 0 et trame finale déjà vue → `{ kind: 'reconciled', remoteState: 'completed' }`
  - `'exited'` interrompu → `{ kind: 'reconciled', remoteState: 'cancelled' }`
  - `'exited'` en erreur → `{ kind: 'reconciled', remoteState: 'failed' }`

---

## 6. Politique d’usage (`UsagePolicy`) et sécurité

1. **Aucune exécution sans `UsagePolicy` explicite** : `ExecutionManager.start()` impose `policyGate(request.binding, request.use, policy).allowed === true`.
2. **Contraintes `UseContext` recommandées pour un usage personnel local** :
   ```ts
   const use: UseContext = {
     trigger: 'user',
     execution: 'interactive',
     authentication: 'native',
     billing: 'subscription',
     integration: 'personal',
     distribution: 'private',
     purpose: 'agent-task',
   };
   ```
3. **Note sur `IC-10` (`consumer-migration.ts`)** : `migrationBinding()` bloque volontairement `user-profile` et `inherited-process` pour la migration automatisée non supervisée. Un hôte desktop local interactif (`pet-connect`) qui utilise la session native de l’utilisateur doit soit :
   - construire un `Binding` + `UsagePolicy` signé par l’hôte avec `trigger: 'user'`, `integration: 'personal'`, `distribution: 'private'`,
   - soit, s’il passe par `IC-10`, utiliser un profil `dedicated-account` préflighté.
   Cette distinction est explicite pour ne pas contourner `IC-10`.
4. **Exposition de `nativeSessionRef`** : dans `ExecutionManager.receipt()`, `nativeSessionRef` est actuellement figé à `null` (`src/execution-manager.ts:34`). Pour activer la continuité de fil (`--conversation <id>`) en tranche `IC-AGY-3`, il faudra étendre proprement `InvocationPort.start()` ou le `Run` d’`ExecutionManager` pour propager un `nativeSessionRef` validé (opaque, borné, sans chemin).

---

## 7. Fichiers proposés dans `inference-connect`

| Fichier | Rôle |
|---|---|
| `src/antigravity-frames.ts` *(NEW)* | Encodage trame `stdin` et décodage fail-closed des trames `stdout` `agy-stream-json` |
| `src/antigravity.ts` *(NEW)* | `createAntigravityConnector(config)` implémentant `Connector & { dispose(): Promise<void> }` |
| `src/index.ts` *(MODIFY)* | Ré-export de `createAntigravityConnector` et `AntigravityConfig` |
| `tests/antigravity.test.ts` *(NEW)* | Tests unitaires/fixtures (mock child process stdio, streaming, cancel, erreurs, limites, fail-closed) |
| `qualification/antigravity-live.ts` *(NEW)* | Script opt-in `INFERENCE_CONNECT_LIVE_AGY=1 npm run qualify:antigravity` (calqué sur `IC-3G2`) |
| `docs/ANTIGRAVITY-LIVE-GENERATION.md` *(NEW, après qualif)* | Compte-rendu daté de qualification live (modèle servi, latence, trames observées) |

---

## 8. Plan de livraison incrémental et vérification

1. **`IC-AGY-0` — Capture du protocole réel** : 1 test manuel `agy --print --input-format stream-json --output-format stream-json` pour figer les schémas exacts `stdin`/`stdout` dans `tests/fixtures/antigravity/`.
2. **`IC-AGY-1` — Connecteur fixture-backed (`one-shot`)** : `src/antigravity-frames.ts`, `src/antigravity.ts`, `tests/antigravity.test.ts` ; `npm test` + `npm run typecheck` strict (`tsc --strict`) sans aucun appel réseau ni spawn réel d’`agy`.
3. **`IC-AGY-2` — Qualification live opt-in** : `INFERENCE_CONNECT_LIVE_AGY=1 npm run qualify:antigravity` (1 tour simple `"ping"` + 1 tour annulé via `control.interrupt`) et rédaction de `docs/ANTIGRAVITY-LIVE-GENERATION.md`.
4. **`IC-AGY-3` — Continuité de conversation (`SessionPort`)** : propagation de `nativeSessionRef` dans `ExecutionManager`, passage de `--conversation <id>` sur les tours suivants, et tests de reprise.
5. **`IC-AGY-4` — Miroir `inference-registry`** : ajouter `adapters/antigravity` dans `inference-registry` pour exposer la découverte des capacités Antigravity dans l’Explorer.
