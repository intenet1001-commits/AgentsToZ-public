import {Buffer} from 'node:buffer';
import {createHash,X509Certificate} from 'node:crypto';
import {b64,demand,keyString,Fault} from './protocol';

// Pinned Apple App Attestation Root CA, also used by ScreenControlCore/AppAttest.swift.
const rootDER=Buffer.from([
  'MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYwJAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0',
  'YXRpb24gUm9vdCBDQTETMBEGA1UECgwKQXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa',
  'Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlvbiBSb290IENBMRMwEQYDVQQKDApBcHBs',
  'ZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9ybmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh',
  'NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9auYen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9T',
  'gS41o0IwQDAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw',
  'CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4',
  'xDgEgllF7En3VcE3iexZZtKeYnpqtijVoyFraWVIyd/dganmrduC1bmTBGwD',
].join(''),'base64');
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest();
const productionAppIds=['DA8QKAQ2C9.com.intenet.agentstoz.mobile.testflight','DA8QKAQ2C9.com.intenet.agentstoz.mobile'];
const production=Buffer.concat([Buffer.from('appattest'),Buffer.alloc(7)]);
const nonceOID=Buffer.from('2a864886f763640802','hex');

type CBOR=string|number|Buffer|CBOR[]|Map<string,CBOR>;
function decodeCBOR(data:Buffer):CBOR {
  let offset=0,budget=64;
  function take(size:number):Buffer{
    demand(size>=0&&offset+size<=data.length,'PHONE_ATTESTATION_INVALID');
    const value=data.subarray(offset,offset+size);offset+=size;return value;
  }
  function item(depth:number):CBOR {
    demand(depth<=5&&--budget>=0,'PHONE_ATTESTATION_INVALID');
    const first=take(1)[0]!,major=first>>5,extra=first&31;
    demand(extra<=26,'PHONE_ATTESTATION_INVALID');
    const len=extra<24?extra:take(2**(extra-24)).readUIntBE(0,2**(extra-24));
    if(major===0)return len;
    if(major===2)return take(len);
    if(major===3)return new TextDecoder('utf-8',{fatal:true}).decode(take(len));
    demand((major===4||major===5)&&len<=16,'PHONE_ATTESTATION_INVALID');
    if(major===4)return Array.from({length:len},()=>item(depth+1));
    const nodes=new Map<string,CBOR>();
    for(let index=0;index<len;index++){const key=item(depth+1);demand(typeof key==='string'&&!nodes.has(key),'PHONE_ATTESTATION_INVALID');nodes.set(key,item(depth+1));}
    return nodes;
  }
  const value=item(0);demand(offset===data.length,'PHONE_ATTESTATION_INVALID');return value;
}

function der(data:Buffer):{tag:number;data:Buffer}[] {
  const nodes:{tag:number;data:Buffer}[]=[];let offset=0;
  while(offset<data.length){
    const tag=data[offset++]!,first=data[offset++];
    demand(first!==undefined&&(tag&31)!==31,'PHONE_ATTESTATION_INVALID');
    let len=first;
    if(first>=128){const n=first-128;demand(n>=1&&n<=3&&offset+n<=data.length&&data[offset]!==0,'PHONE_ATTESTATION_INVALID');len=data.readUIntBE(offset,n);offset+=n;demand(len>=128,'PHONE_ATTESTATION_INVALID');}
    demand(offset+len<=data.length&&nodes.length<64,'PHONE_ATTESTATION_INVALID');
    nodes.push({tag,data:data.subarray(offset,offset+len)});offset+=len;
  }
  return nodes;
}
function only(data:Buffer,tag:number):Buffer {
  const nodes=der(data);demand(nodes.length===1&&nodes[0]?.tag===tag,'PHONE_ATTESTATION_INVALID');return nodes[0].data;
}
function leafNonce(certificate:Buffer):Buffer {
  const tbs=der(only(certificate,0x30))[0];demand(tbs?.tag===0x30,'PHONE_ATTESTATION_INVALID');
  const wrappers=der(tbs.data).filter(node=>node.tag===0xa3);demand(wrappers.length===1,'PHONE_ATTESTATION_INVALID');
  const matched=der(only(wrappers[0]!.data,0x30)).map(ext=>{demand(ext.tag===0x30,'PHONE_ATTESTATION_INVALID');return der(ext.data);})
    .filter(parts=>parts[0]?.tag===0x06&&parts[0].data.equals(nonceOID));
  const parts=matched[0],value=parts?.at(-1);
  demand(matched.length===1&&parts&&(parts.length===2||parts.length===3&&parts[1]?.tag===1)&&value?.tag===4,'PHONE_ATTESTATION_INVALID');
  return only(only(only(value.data,0x30),0xa1),4);
}

export function verifyPhoneInviteAttestation(keyId:unknown,object:unknown,clientDataHash:Buffer,now:number):void {
  verifyAppAttestation(keyId,object,clientDataHash,now,productionAppIds,production);
}

// The issuer route only calls the pinned production validator above. The independent historical Apple test vector
// uses its own App ID and environment while exercising the same trusted root, DER/CBOR parser and signature checks.
export function verifyAppAttestation(keyId:unknown,object:unknown,clientDataHash:Buffer,now:number,appIds:readonly string[],aaguid:Buffer):void {
  try {
    const id=b64(keyId,43),attestation=decodeCBOR(b64(object,16_000));
    demand(id.length===32&&attestation instanceof Map&&attestation.get('fmt')==='apple-appattest','PHONE_ATTESTATION_INVALID');
    const statement=attestation.get('attStmt'),auth=attestation.get('authData');
    demand(statement instanceof Map&&Buffer.isBuffer(auth)&&auth.length>=87,'PHONE_ATTESTATION_INVALID');
    const chain=statement.get('x5c'),receipt=statement.get('receipt');
    demand(Array.isArray(chain)&&chain.length===2&&Buffer.isBuffer(chain[0])&&Buffer.isBuffer(chain[1])&&Buffer.isBuffer(receipt)&&receipt.length>0,'PHONE_ATTESTATION_INVALID');
    const [leaf,intermediate,root]=[chain[0],chain[1],rootDER].map(bytes=>new X509Certificate(bytes));
    demand(leaf&&intermediate&&root&&!leaf.ca&&intermediate.ca&&root.ca&&[leaf,intermediate,root].every(cert=>Date.parse(cert.validFrom)<=now&&now<Date.parse(cert.validTo)), 'PHONE_ATTESTATION_INVALID');
    demand(leaf.checkIssued(intermediate)&&leaf.verify(intermediate.publicKey)&&intermediate.checkIssued(root)&&intermediate.verify(root.publicKey),'PHONE_ATTESTATION_INVALID');
    demand(leafNonce(chain[0]).equals(sha(Buffer.concat([auth,clientDataHash])))&&sha(Buffer.from(keyString(leaf.publicKey),'base64url')).equals(id),'PHONE_ATTESTATION_INVALID');
    demand(appIds.some(appId=>sha(appId).equals(auth.subarray(0,32)))&&auth.readUInt32BE(33)===0&&auth.subarray(37,53).equals(aaguid)
      &&auth.readUInt16BE(53)===32&&auth.subarray(55,87).equals(id),'PHONE_ATTESTATION_INVALID');
  }catch{throw new Fault('PHONE_ATTESTATION_INVALID');}
}
