import type { Port, ConnectorDescriptor, DiscoveryPort, ActivationPort, InvocationPort, EventPort, SessionPort, ApprovalPort, ControlPort, ArtifactPort, UsagePort } from './contracts.ts';
export interface ConnectorPorts {
 discovery: DiscoveryPort; activation: ActivationPort; invocation: InvocationPort; events: EventPort;
 session?: SessionPort; approval?: ApprovalPort; control?: ControlPort; artifact?: ArtifactPort; usage?: UsagePort;
}
export interface Connector { descriptor: ConnectorDescriptor; ports: ConnectorPorts }
const methods = {discovery:['inspect'],activation:['activate','release'],invocation:['start'],events:['events'],session:['read','resume'],approval:['decide'],control:['interrupt','reconcile'],artifact:['list','fetch'],usage:['inspectUsage']} as const;
const required: readonly Port[] = ['discovery','activation','invocation','events'];
/** Registration checks shape, not authorization or provider qualification. Trusted local implementations only. */
export function createConnectorRegistry() {
 const entries = new Map<string, Connector>();
 return Object.freeze({
  register(connector: Connector): void {
   const d = connector.descriptor;
   if(d.schemaVersion !== 'connector/v1' || typeof d.id !== 'string' || !/^[a-z][a-z0-9._-]{0,127}$/.test(d.id) || typeof d.version !== 'string' || !d.version.trim() || !Array.isArray(d.ports)) throw Error('invalid descriptor');
   const declared = new Set(d.ports);
   if(declared.size !== d.ports.length || required.some(p=>!declared.has(p)) || [...declared].some(p=>!Object.hasOwn(methods,p))) throw Error('invalid declared ports');
   if(entries.has(d.id)) throw Error('duplicate connector');
   const bound: Record<string, unknown> = {};
   for(const p of Object.keys(methods) as Port[]) {
    const impl = connector.ports[p];
    if(declared.has(p) !== (impl !== undefined)) throw Error('port mismatch: '+p);
    if(!impl) continue;
    const target = impl as unknown as Record<string, unknown>;
    const facade: Record<string, unknown> = {};
    for(const m of methods[p]) {
     const fn = target[m];
     if(typeof fn !== 'function') throw Error('missing method: '+p+'.'+m);
     facade[m] = fn.bind(impl);
    }
    bound[p] = Object.freeze(facade);
   }
   const descriptor = Object.freeze({...d,ports:Object.freeze([...d.ports])});
   entries.set(d.id,Object.freeze({descriptor,ports:Object.freeze(bound) as unknown as ConnectorPorts}));
  },
  get(id:string): Connector | undefined {return entries.get(id);},
  list(): readonly ConnectorDescriptor[] {return Object.freeze([...entries.values()].map(c=>c.descriptor));}
 });
}
