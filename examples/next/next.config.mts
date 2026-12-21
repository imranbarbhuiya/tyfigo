import { withTyfigo } from 'tyfigo/next';

// This project types config imports with the content mapper, which Next's own type check cannot run.
export default withTyfigo({}, { typeCheck: true });
