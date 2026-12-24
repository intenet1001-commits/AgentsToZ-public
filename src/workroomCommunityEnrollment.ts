import {isCommunityEnrollmentBinding, type CommunityEnrollmentBinding} from './communityEnrollmentTrust';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
export type EnrollmentProof = CommunityEnrollmentBinding;
export interface EnrollmentScope {
  subject: string;
  host: string;
  controller: string;
  profileId: string;
  screenFingerprint: string;
  anchorDigest: string;
}
export type EnrollmentOperation =
  | {action: 'community.enrollmentTrust'}
  | {action: 'community.enrollmentBind'; enrollment: EnrollmentProof};
export interface EnrollmentConnection {
  receiver: object;
  host: string;
  controller: string;
  target: string;
  send(operation: EnrollmentOperation): Promise<unknown>;
}
type Connection = () => EnrollmentConnection | null;
const record = (s: unknown): s is Record<string, unknown> => typeof s === 'object' && s !== null && !Array.isArray(s);
const exact = (s: Record<string, unknown>, keys: string[]) => Object.keys(s).length === keys.length && keys.every(k => Object.hasOwn(s, k));
function validScope(value: unknown): value is EnrollmentScope {
  if (!record(value) || !exact(value, ['host','subject','controller','profileId','anchorDigest','screenFingerprint'])) return false;
  return ['subject','host','controller','profileId'].every(k => typeof value[k] === 'string' && uuid.test(value[k]))
    && ['anchorDigest','screenFingerprint'].every(k => typeof value[k] === 'string' && digest.test(value[k]));
}
function sameConnection(a: EnrollmentConnection, b: EnrollmentConnection | null) {
  return b !== null && a.receiver === b.receiver && a.host === b.host && a.controller === b.controller && a.target === b.target;
}
/** User, target, and authenticated transport must survive every async boundary. No account tokens enter the bridge. */
export function communityEnrollmentClient(connection: Connection, onlineMember: () => Promise<string | null>) {
  let prepared: {scope: EnrollmentScope; route: EnrollmentConnection} | null = null;
  const read = async (): Promise<EnrollmentScope | null> => {
    const route = connection();
    if (!route) return null;
    const subject = await onlineMember();
    if (!subject || !sameConnection(route, connection())) return null;
    const response = await route.send({action: 'community.enrollmentTrust'});
    if (!record(response) || !exact(response, ['kind','action','profileId','anchorDigest','screenFingerprint'])
        || response.kind !== 'workspace' || response.action !== 'community.enrollmentTrust') return null;
    const value = {subject, host:route.host, controller:route.controller, profileId:response.profileId,
      anchorDigest:response.anchorDigest, screenFingerprint:response.screenFingerprint};
    if (!validScope(value) || await onlineMember() !== subject || !sameConnection(route, connection())) return null;
    prepared = {scope:value, route};
    return value;
  };
  const bind = async (scope: unknown, enrollment: unknown): Promise<boolean> => {
    const start = prepared;
    if (!start || !validScope(scope) || !isCommunityEnrollmentBinding(enrollment)
        || !Object.entries(start.scope).every(([k,v]) => scope[k as keyof EnrollmentScope] === v)
        || !sameConnection(start.route, connection()) || await onlineMember() !== scope.subject
        || prepared !== start || !sameConnection(start.route, connection())) return false;
    const reply = await start.route.send({action:'community.enrollmentBind', enrollment});
    return record(reply) && exact(reply, ['kind','action','bound']) && reply.kind === 'workspace'
      && reply.action === 'community.enrollmentBind' && reply.bound === true && await onlineMember() === scope.subject
      && prepared === start && sameConnection(start.route, connection());
  };
  return {read, bind};
}
