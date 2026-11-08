#!/usr/bin/env node
// Stand-in for the GitHub CLI: canned issues, PRs and a failing CI log.
const a = process.argv.slice(2), j = (o) => console.log(JSON.stringify(o));
if (a[0] === 'issue' && a[1] === 'list') j([{ number: 7, title: 'Login button broken', url: 'https://github.com/o/r/issues/7', labels: [{ name: 'bug' }] }]);
else if (a[0] === 'issue' && a[1] === 'view') j({ number: 7, title: 'Login button broken', body: 'Clicking login does nothing.', url: 'https://github.com/o/r/issues/7', comments: [{ author: { login: 'amy' }, body: 'Also on Safari' }] });
else if (a[0] === 'pr' && a[1] === 'list') j([{ number: 9, title: 'Add login', url: 'https://github.com/o/r/pull/9', headRefName: 'feat', statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/55/job/1' }] }]);
else if (a[0] === 'pr' && a[1] === 'view') j({ number: 9, title: 'Add login', url: 'https://github.com/o/r/pull/9', headRefName: 'feat', reviews: [{ author: { login: 'bob' }, state: 'CHANGES_REQUESTED', body: 'Rename foo' }], comments: [], statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/55/job/1' }] });
else if (a[0] === 'run' && a[1] === 'view') console.log('test\tAssertionError: expected 1 to equal 2');
else { console.error('unexpected: ' + a.join(' ')); process.exit(1); }
