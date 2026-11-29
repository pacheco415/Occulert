import assert from 'node:assert/strict';

export function getHost(container, predicate) {
  const matches = container.queryAll(predicate);
  assert.equal(matches.length, 1, 'Expected one matching rendered host element');
  return matches[0];
}

export function byType(container, type) {
  return getHost(container, node => node.type === type);
}

export function withProps(props) {
  return node => Object.entries(props).every(([key, value]) => node.props[key] === value);
}

export function byProps(container, props) {
  return getHost(container, withProps(props));
}

export function renderedTree(container) {
  const children = container.children.map(child => typeof child === 'string' ? child : child.toJSON());
  return children.length > 1 ? children : children[0] ?? null;
}
