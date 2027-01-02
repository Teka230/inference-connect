import type {EmbeddingOptions,EmbeddingBatch,EmbeddingSummary} from './embedding.ts';
import type {ImageInput} from './image-input.ts';
import type {GenerationMode} from './generation-mode.ts';
import type {OutputFormat,OutputValidation} from './structured-output.ts';
import type {ToolCall,ToolDeclaration,ToolFollowUp} from './tools.ts';
/** IC-0: contracts only. No provider, credential, transport or process implementation. */
export type Ref = string;
export type Port = 'discovery'|'activation'|'invocation'|'events'|'session'|'approval'|'control'|'artifact'|'usage';
export interface ConnectorDescriptor { schemaVersion:'connector/v1'; id:Ref; version:string; ports:readonly Port[] }
export interface Activation { schemaVersion:'activation/v1'; id:Ref; connectorId:Ref; kind:'spawn'|'attach'|'cli'|'remote'|'sdk'|'manual'; transport:string; protocol:string; ownership:'owned'|'borrowed'; lifecycle:'one-shot'|'persistent' }
export interface Binding { schemaVersion:'execution-binding/v1'; id:Ref; consumerRef:Ref; connectorId:Ref; activationId:Ref; engineId:Ref; modelId:Ref|null; accountRef:Ref|null; profileRef:Ref; workspaceRef:Ref|null; sessionRef:Ref|null; fingerprint:string }
export interface UseContext { trigger:'user'|'programmatic'|'scheduled'|'event'; execution:'interactive'|'headless'|'batch'; authentication:'native'|'api-key'|'oauth'|'none'; billing:'subscription'|'metered-api'|'local'; integration:'personal'|'third-party'|'shared-service'; distribution:'private'|'open-source'|'commercial'; purpose:'agent-task'|'model-inference' }
export interface UsagePolicy { schemaVersion:'usage-policy/v1'; id:Ref; bindingFingerprint:string; context:UseContext; decision:'allowed'|'conditional'|'denied'|'unverified'; source:string; reviewedAt:string; expiresAt:string; conditions:readonly string[] }
/** Model-defined exact controls; null means provider default, omission means no override. */
export type ReasoningValue = boolean|string|null;
export interface InferenceControls {
 reasoning?:ReasoningValue;
 temperature?:number; topK?:number; topP?:number; minP?:number; seed?:number;
 contextTokens?:number; maxOutputTokens?:number;
 repeatPenalty?:number; repeatLastN?:number; presencePenalty?:number; frequencyPenalty?:number;
 stopSequences?:readonly string[];
}
export interface GenerationUsage { inputTokens?:number; cachedInputTokens?:number; outputTokens?:number; totalDurationNs?:number; loadDurationNs?:number; inputDurationNs?:number; outputDurationNs?:number }
export interface GenerationResult { servedModel:Ref; finishReason:string|null; usage:GenerationUsage; reasoningTraceObserved:boolean; outputValidation?:OutputValidation }
export interface ReasoningControls { state:'known'|'unknown'|'invalid'; values?:readonly (boolean|string)[]; default?:boolean|string }
/** Caller-owned text history; never an assertion of a native provider session. */
export interface ConversationContext {system?:string;history?:readonly {role:'user'|'assistant';content:string}[]}
export interface Invocation { schemaVersion:'invocation/v1'; id:Ref; binding:Binding; prompt:string; contextRefs:readonly Ref[]; requiredCapabilities:readonly string[]; use:UseContext; controls?:InferenceControls; conversation?:ConversationContext; outputFormat?:OutputFormat; generation?:GenerationMode; images?:readonly ImageInput[]; embedding?:EmbeddingOptions; tools?:readonly ToolDeclaration[]; toolFollowUp?:ToolFollowUp }
export interface Conversation { schemaVersion:'conversation/v1'; bindingId:Ref; externalSessionId:Ref; revision:Ref|null; observedAt:string; completeness:'complete'|'partial'|'unknown'; messages:readonly {id:Ref;role:'user'|'assistant'|'tool'|'system';text:string}[] }
export interface Artifact { schemaVersion:'artifact/v1'; id:Ref; executionId:Ref; nativeTurnRef:Ref|null; mediaType:string; bytes:number; sha256:string; origin:'native-event'|'download'|'workspace'|'response'; attribution:'verified'|'unverified'; contentRef:Ref }
export interface Approval { schemaVersion:'approval/v1'; id:Ref; executionId:Ref; nativeRequestRef:Ref; description:string; expiresAt:string; options:readonly ('approve'|'reject')[] }
export type State='created'|'authorizing'|'running'|'awaiting_approval'|'cancelling'|'disconnected'|'completed'|'failed'|'cancelled';
export type Event = { schemaVersion:'execution-event/v1'; executionId:Ref; seq:number; at:string; nativeRef?:Ref; nativeSessionRef?:Ref|null; nativeTurnRef?:Ref|null; nativeItemRef?:Ref|null } & (
 {kind:'authorizing'|'started'|'disconnected'|'cancel_requested'|'failed'|'cancelled'}|
 {kind:'completed';result?:GenerationResult;embedding?:never}|
 {kind:'completed';result?:never;embedding:EmbeddingBatch}|
 {kind:'approval_required';approval:Approval}|
 {kind:'approval_decided';approvalId:Ref;decision:'approve'|'reject'}|
 {kind:'reconciled';remoteState:'awaiting_approval';approval:Approval}|
 {kind:'reconciled';remoteState:'running'|'cancelling'|'completed'|'failed'|'cancelled'}|
 {kind:'text_delta'|'reasoning_delta';text:string}|{kind:'tool_calls';calls:readonly ToolCall[]}|{kind:'artifact';artifact:Artifact});
export interface Receipt { schemaVersion:'execution-receipt/v1'; executionId:Ref; bindingId:Ref; policyId:Ref; requestedModel:Ref|null; servedModel:Ref|null; nativeSessionRef:Ref|null; nativeTurnRef:Ref|null; state:State; lastSequence:number; artifactRefs:readonly Ref[]; approval?:Approval; generationResult?:GenerationResult; requestedControls?:InferenceControls; embeddingResult?:EmbeddingSummary }
export interface InvocationPort { start(request:Invocation,signal:AbortSignal):Promise<{executionId:Ref;nativeTurnRef:Ref|null;nativeSessionRef?:Ref|null}> }
export interface ActivationPort { activate(activation:Activation,signal:AbortSignal):Promise<{connectionRef:Ref}>; release(connectionRef:Ref):Promise<void> }
export interface EventPort { events(executionId:Ref,afterSequence:number,signal:AbortSignal):AsyncIterable<Event> }
export interface SessionPort { read(binding:Binding,signal:AbortSignal):Promise<Conversation>; resume(binding:Binding,signal:AbortSignal):Promise<{nativeSessionRef:Ref}> }
export interface ApprovalPort { decide(executionId:Ref,approvalId:Ref,decision:'approve'|'reject',signal:AbortSignal):Promise<void> }
export interface ControlPort { interrupt(executionId:Ref,signal:AbortSignal):Promise<void>; reconcile(executionId:Ref,afterSequence:number,signal:AbortSignal):Promise<Event> }
export interface ArtifactPort { list(executionId:Ref,signal:AbortSignal):Promise<readonly Artifact[]>; fetch(ref:Ref,signal:AbortSignal):Promise<Uint8Array> }
export interface DiscoveryPort { inspect(signal:AbortSignal):Promise<{descriptor:ConnectorDescriptor;capabilityIds:readonly string[]; reasoningControls?:ReasoningControls; generationModes?:readonly GenerationMode['mode'][]}> }
export interface UsagePort { inspectUsage(binding:Binding,signal:AbortSignal):Promise<{observedAt:string;remainingRequests:number|null}> }
