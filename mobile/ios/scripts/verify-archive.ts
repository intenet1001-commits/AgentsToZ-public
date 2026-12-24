import {inspectTestFlightArchive, inspectUnsignedArchive} from './ios-release-readiness';
// `<archive>`: the unsigned rehearsal. `--testflight <archive>`: the signed TestFlight archive's push gate, before export.
const args=process.argv.slice(2);
const testflight=args.length===2&&args[0]==='--testflight';
if(!(args.length===1&&!args[0]!.startsWith('--'))&&!testflight)
  throw Error('Usage: bun mobile/ios/scripts/verify-archive.ts [--testflight] <local.xcarchive>');
const report=testflight?inspectTestFlightArchive(args[1]!):inspectUnsignedArchive(args[0]!);
console.log(JSON.stringify(report,null,2));
if(!report.archiveValid)process.exitCode=1;
