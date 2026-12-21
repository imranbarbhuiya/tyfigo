import { withTyfigo } from 'tyfigo/next';

// tsconfig.json registers the content mapper, which Next's own type check cannot run, so withTyfigo runs
// tsc --noEmit --runExternalCode after the production compile instead.
export default withTyfigo({});
