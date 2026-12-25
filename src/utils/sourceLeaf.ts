import { isPlainObject } from "./validation.js";

// FullSignalK stores the selected publisher at the top level and secondary
// publishers under values[$source], where the nested $source is optional.
export function sourceLeaf(node: unknown, source: string) {
	if (!isPlainObject(node) || !source) return undefined;
	if (node.$source === source) return node;
	if (!isPlainObject(node.values) || !Object.hasOwn(node.values, source)) return undefined;
	const leaf = node.values[source];
	if (!isPlainObject(leaf) || (leaf.$source !== undefined && leaf.$source !== source))
		return undefined;
	return leaf;
}
