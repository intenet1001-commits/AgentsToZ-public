import { join } from 'node:path';
import { AutomaticErrorReports as Reporter } from './automaticErrorReports';
import { readPrivateFileStrict, writePrivateFileAtomically } from './remoteControlHostVault';

type ServerEffects = Omit<ConstructorParameters<typeof Reporter>[0], 'read' | 'write' | 'shared'> & {directory: string};

export class AutomaticErrorReports extends Reporter {
  constructor({directory, ...effects}: ServerEffects) {
    const file = join(directory, effects.liveActivity?'automatic-live-activity.json':'automatic-error-report.json');
    super({
      ...effects,
      read: () => readPrivateFileStrict(file),
      write: content => writePrivateFileAtomically(directory, file, content),
    });
  }
}
