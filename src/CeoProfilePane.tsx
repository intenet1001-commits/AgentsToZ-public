import {UserProfilePanel} from './UserProfilePanel';
import {requestUserProfile} from './userProfileClient';

/**
 * The CEO profile opens straight into its editor. There is nothing to set up first: outside a community it is this
 * Mac's CEO profile, and inside one every device shares it automatically (see `UserProfileHost`).
 */
export function CeoProfilePane() {
  return <section className="rooms-pane" data-testid="rooms-ceo-profile">
    <div className="rooms-pane__body">
      <UserProfilePanel request={requestUserProfile} community/>
    </div>
  </section>;
}
