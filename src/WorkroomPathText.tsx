/**
 * A project-relative path that folds in the middle: its first folder and its file name stay, the folders between them give
 * way first (desk review 3921 ⑥a — the right-to-left ellipsis showed 「…on/91933b87-2743-…」 and hid which folder a hook's
 * cache file was in). Width-driven by CSS (WorkroomPathText.css), so nothing is cut while there is room. The whole path is
 * the title and is read once, as one string, by a screen reader. The visible parts are drawn from data-text by CSS (::before),
 * so the page's text (innerText, copy) holds the path once, not the parts and the path again.
 */
import './WorkroomPathText.css';

export function workroomPathParts(path: string): {head: string; middle: string; tail: string} {
  const parts = path.split('/');
  if (parts.length < 2) return {head: '', middle: '', tail: path};
  const tail = parts.pop()!, head = `${parts.shift()!}/`;
  return {head, middle: parts.length ? `${parts.join('/')}/` : '', tail};
}

export function WorkroomPathText({path}: {path: string}) {
  const {head, middle, tail} = workroomPathParts(path);
  return <span className="workroom-path" dir="ltr" title={path}>
    {head && <span className="workroom-path-head" aria-hidden="true" data-text={head}/>}
    {middle && <span className="workroom-path-middle" aria-hidden="true" data-text={middle}/>}
    <span className="workroom-path-tail" aria-hidden="true" data-text={tail}/>
    <span className="workroom-path-sr">{path}</span>
  </span>;
}
