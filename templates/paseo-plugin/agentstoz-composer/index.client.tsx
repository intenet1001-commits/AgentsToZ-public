import type { PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';
import {effortTiers,planPaseoConfiguration,type EffortTier} from './shared/automaticConfiguration';

const agentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const serverIdPattern = /^srv_[A-Za-z0-9_-]{6,96}$/;
const workspaceIdPattern = /^wks_[A-Za-z0-9_-]{1,96}$/;
const maxComposers = 64;

/** Identifies the original composer and exposes its own model and effort controls to macOS Accessibility. */
export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const registered = new Map<string, { serverId: string; workspaceId: string; buttons: PluginButtonRegistration[] }>();

  const remove = (id: string) => {
    registered.get(id)?.buttons.forEach(button=>button.remove());
    registered.delete(id);
  };

  async function configure(serverId:string,id:string,workspaceId:string,tier:EffortTier){
    const agent=client.paseo.agents.ref(id);
    const read=async(expectedProvider?:string)=>{
      const current=(await agent.refresh())?.agent;
      const [composer]=client.composers({agentId:id});
      const registration=registered.get(id);
      if(lifetime.signal.aborted||registration?.serverId!==serverId||registration.workspaceId!==workspaceId
        ||client.paseo.agents.ref(id).address.serverId!==serverId||!current||current.id!==id
        ||current.workspaceId!==workspaceId||current.archivedAt||current.pendingPermissions.length
        ||(current.status!=='idle'&&current.status!=='closed')||expectedProvider&&current.provider!==expectedProvider
        ||composer?.context!=='agent'||composer.agent.provider!==current.provider||composer.prompt!=='')return null;
      return {current,composer};
    };
    const start=await read();
    const model=start?.current.model,effort=start?.current.thinkingOptionId??start?.current.effectiveThinkingOptionId;
    if(!start||!model||!effort)return;
    const {provider,cwd}=start.current;
    const catalogue=await client.paseo.providers.listModels(provider,{cwd});
    const fresh=await read(provider);
    if(!fresh||fresh.current.model!==model||(fresh.current.thinkingOptionId??fresh.current.effectiveThinkingOptionId)!==effort||catalogue.provider!==provider)return;
    const plan=planPaseoConfiguration(tier,{model,effort},catalogue);
    if(!plan)return;
    if(plan.before.id!==plan.model.id)await fresh.composer.setModel(plan.model.id);
    const selected=await read(provider);
    const selectedModel=selected?.current.model;
    if(!selected||!selectedModel||selectedModel!==plan.model.id&&!plan.model.aliases?.includes(selectedModel))return;
    const selectedEffort=selected.current.thinkingOptionId??selected.current.effectiveThinkingOptionId;
    if(selectedEffort!==plan.thinking.id)await selected.composer.setThinking(plan.thinking.id);
  }

  const show = ({ id, workspaceId }: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agentIdPattern.test(id)) return;
    const serverId = client.paseo.agents.ref(id).address.serverId;
    const registration = registered.get(id);
    if (registration && workspaceId && registration.workspaceId === workspaceId && registration.serverId === serverId) return;
    remove(id);
    if (!serverIdPattern.test(serverId) || !workspaceId || !workspaceIdPattern.test(workspaceId) || registered.size >= maxComposers) return;
    const address = `${serverId} ${id}`;

    const marker = client.addComposerPill({
      id: 'atz-composer-' + id,
      workspaceId,
      agentId: id,
      button: {
        title: 'AgentsToZ composer ' + address,
        label: 'AgentsToZ',
        icon: 'Scan',
        behavior: {
          kind: 'action',
          async onPress() {
            const [composer] = client.composers({ agentId: id });
            if (!lifetime.signal.aborted && registered.get(id)?.serverId===serverId
              && client.paseo.agents.ref(id).address.serverId===serverId && composer?.context === 'agent') await composer.focus();
          },
        },
      },
    });
    const buttons=[marker];
    for(const tier of effortTiers){
      buttons.push(client.addComposerPill({id:'atz-'+tier+'-'+id,workspaceId,agentId:id,button:{
        title:`AgentsToZ set ${tier} ${address}`,label:tier[0]!.toUpperCase()+tier.slice(1),icon:'Gauge',
        behavior:{kind:'action',onPress:()=>configure(serverId,id,workspaceId,tier)},
      }}));
    }
    registered.set(id, { serverId, workspaceId, buttons });
  };

  void client.paseo.agents.list({ filter: { includeArchived: false }, subscribe: {}, signal: lifetime.signal }).then(({ subscription }) => {
    if (lifetime.signal.aborted) return;
    subscription.subscribe({
      snapshot({ entries }) {
        const present = new Set(entries.map(({ agent }) => agent.id));
        for (const id of registered.keys()) if (!present.has(id)) remove(id);
        for (const { agent } of entries) show(agent);
      },
      update(message) {
        if (message.type !== 'agent_update' || lifetime.signal.aborted) return;
        const event = message.payload;
        if (event.kind === 'remove') remove(event.agentId);
        else show(event.agent);
      },
    });
  }).catch(error => {
    if (!lifetime.signal.aborted) console.error('AgentsToZ could not identify the Paseo composers.', error);
  });

  return () => {
    lifetime.abort();
    for (const id of registered.keys()) remove(id);
  };
}
