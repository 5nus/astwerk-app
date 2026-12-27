// A flat list grouped by parent is already the whole tree. Keep the
// application stack independent of its depth and preserve sibling order.
export function* branches(below, root = null) {
  const stack = [{ parent: root, at: 0, children: below.get(root) ?? [] }];
  while (stack.length) {
    const frame = stack.at(-1);
    if (frame.at === frame.children.length) { stack.pop(); continue; }
    const entry = frame.children[frame.at++];
    yield { entry, parent: frame.parent, depth: stack.length };
    const children = below.get(entry.id);
    if (children?.length) stack.push({ parent: entry.id, at: 0, children });
  }
}
