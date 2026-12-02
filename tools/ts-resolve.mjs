/**
 * 运行时解析器：把 @pas/* 工作区包名映射到真实源码路径。
 *
 * 为什么不用 node_modules 链接：Node 的类型擦除明确拒绝 node_modules 下的 .ts 文件
 * （ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING），而本机没有可用的打包器。
 * 该钩子让源码保持“包名引用”的清晰边界，又能在无构建步骤下直接跑测试。
 */
import { registerHooks } from 'node:module'

const workspace = new URL('../packages/', import.meta.url)

const packages = {
  '@pas/domain': 'domain',
  '@pas/kernel': 'kernel',
  '@pas/application': 'application',
  '@pas/persistence': 'persistence',
  '@pas/projection': 'projection',
  '@pas/mcp-server': 'mcp-server',
  '@pas/core': 'apps/core',
  '@pas/protocol': 'protocol',
}

const mapped = new Map(
  Object.entries(packages).map(([specifier, dir]) => [
    specifier,
    new URL(`${dir}/src/index.ts`, workspace).href,
  ]),
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    const target = mapped.get(specifier)
    if (target !== undefined && context.parentURL !== undefined) {
      return { url: target, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})
