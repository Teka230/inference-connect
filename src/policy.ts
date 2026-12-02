import type { Binding, UsagePolicy, UseContext } from './contracts.ts';
const keys=['trigger','execution','authentication','billing','integration','distribution','purpose'] as const;
/** A conservative metadata gate, not legal advice or runtime authorization. Conditional rules require a future evaluator. */
export function policyGate(binding:Binding,use:UseContext,policy:UsagePolicy|null,now=Date.now()):{allowed:boolean;reason:string}{
 if(!policy||policy.schemaVersion!=='usage-policy/v1'||policy.bindingFingerprint!==binding.fingerprint)return {allowed:false,reason:'missing_scoped_policy'};
 if(!Number.isFinite(now)||!Number.isFinite(Date.parse(policy.reviewedAt))||!Number.isFinite(Date.parse(policy.expiresAt))||Date.parse(policy.reviewedAt)>now||Date.parse(policy.expiresAt)<=now)return {allowed:false,reason:'stale_policy'};
 if(!policy.source.startsWith('https://')||keys.some(k=>use[k]!==policy.context[k]))return {allowed:false,reason:'unverified_context'};
 if(policy.decision!=='allowed'||policy.conditions.length!==0)return {allowed:false,reason:'policy_not_unconditionally_allowed'};
 return {allowed:true,reason:'scoped_policy_match'};
}
