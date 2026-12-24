import type {AzBrowserLearning} from './types';

export const GITHUB_LEARNING: AzBrowserLearning = {
  id: 'github',
  name: 'GitHub',
  origins: ['https://github.com'],
  summary: 'address patterns for repositories, issues, pull requests and search; which GitHub hosts are a different origin; what the safety gate does and does not pause.',
  checked: 'Address patterns answered HTTP 200 to a plain signed-out fetch on 2026-12-01 (not opened in the AZ browser). Origin and gate statements follow this build\'s code. Signed-in page behaviour and control names are UNVERIFIED in the AZ browser.',
  sections: [
    {title: 'Getting around with navigate', lines: [
      'Prefer navigate with a full address over clicking through menus; every address below stays on https://github.com.',
      'Repository: https://github.com/{owner}/{repo}',
      'Issues: https://github.com/{owner}/{repo}/issues — one issue: /issues/{number}',
      'Pull requests: https://github.com/{owner}/{repo}/pulls — one pull request: /pull/{number}, its changes: /pull/{number}/files',
      'Filtered lists take a q parameter, URL-encoded: /issues?q=is%3Aissue+is%3Aopen+label%3Abug',
      'A file: https://github.com/{owner}/{repo}/blob/{branch}/{path}',
      'Search: https://github.com/search?q={query}&type=repositories (type also takes issues, pullrequests and code; UNVERIFIED: code search asks for a signed-in session)',
    ]},
    {title: 'Reading', lines: [
      'Long pages (a big diff, a long issue thread) exceed the observation budget: when truncated is set, narrow with textFilter or within rather than scrolling and re-observing the whole page.',
      'Lists load more as you go; wait with until=text for something you expect, at most 10 s, then observe.',
      'UNVERIFIED: diffs and file views should be readable as text. If an observation comes back without the content you expect, take one screenshot to see what is on screen before concluding anything.',
    ]},
    {title: 'Other origins you will run into', lines: [
      'gist.github.com, raw.githubusercontent.com, docs.github.com, github.dev, objects.githubusercontent.com and *.github.io are different origins. navigate and open-tab refuse them (origin-outside-grant); a link that leads there returns control to the person.',
      'A "Raw" control leaves the origin: clicking it ends your access and returns control to the person. A "Download" control starts a download, which is refused and listed as blocked. Read the file on its /blob/ page instead, or ask the person.',
      'Release assets and "Download ZIP" are downloads: listed as blocked (kind download), never saved.',
    ]},
    {title: 'Signing in', lines: [
      'https://github.com/login has a password field (seen in the page source on 2026-12-01), which this browser never fills. Use request-human with reason=login.',
      'Two-factor prompts, passkey prompts and "confirm access" pages are the person\'s: request-human with reason=login or confirm.',
      'Signed-out, a private repository answers as "not found". Look for a sign-in link in the observation before reporting that a repository does not exist.',
    ]},
    {title: 'Acting', lines: [
      'UNVERIFIED: comment and issue bodies are plain textareas in most views (fill works); type also reaches a contenteditable editor if fill is refused.',
      'Many GitHub actions that change shared state are named with verbs the gate does not know (see below): creating, merging, closing, approving, re-running. Treat each as needing the person\'s explicit request.',
      'Deleting a repository asks you to type its name: do not. That is the person\'s to do.',
    ]},
  ],
  gate: [
    {name: 'Comment', kind: 'post'},
    {name: 'Submit new issue', kind: 'send'},
    {name: 'Submit review', kind: 'send'},
    {name: 'Delete this repository', kind: 'delete'},
    {name: 'Delete branch', kind: 'delete'},
    {name: 'Create', kind: null},
    {name: 'Create pull request', kind: null},
    {name: 'Merge pull request', kind: null},
    {name: 'Confirm merge', kind: null},
    {name: 'Close issue', kind: null},
    {name: 'Approve', kind: null},
    {name: 'Re-run all jobs', kind: null},
  ],
};
