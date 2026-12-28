import type { PullInfo } from '../types'
import type { Run } from './git'

/** Asking for every open PR's checks at once times out on GitHub, so only these branches are asked for. */
const BRANCHES_PER_QUERY = 40

type Count = { state: string; count: number }
type Node = {
  number: number
  state: PullInfo['state']
  isDraft: boolean
  isCrossRepository: boolean
  mergeable: string
  reviewDecision: string | null
  url: string
  commits: { nodes: { commit: { statusCheckRollup: { state: string; contexts: { checkRunCountsByState: Count[] | null; statusContextCountsByState: Count[] | null } } | null } }[] }
}

const FIELDS = `nodes{number state isDraft isCrossRepository mergeable reviewDecision url commits(last:1){nodes{commit{statusCheckRollup{
state contexts(first:1){checkRunCountsByState{state count} statusContextCountsByState{state count}}}}}}}`

export function pullQuery(branches: string[]) {
  const parts = branches.map((name, i) =>
    `p${i}:pullRequests(headRefName:${JSON.stringify(name)},first:5,orderBy:{field:CREATED_AT,direction:DESC}){${FIELDS}}`)

  return `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts.join('\n')}}}`
}

const FAILED = /^(ACTION_REQUIRED|CANCELLED|ERROR|FAILURE|STARTUP_FAILURE|TIMED_OUT)$/

/** The branch's open PR, else its newest. A fork's branch can share a name with one of ours. */
export function pullInfo(nodes: Node[]): PullInfo | undefined {
  const own = nodes.filter(one => !one.isCrossRepository)
  const node = own.find(one => one.state === 'OPEN') ?? own[0]
  if (!node) return undefined
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup
  const counts = [...(rollup?.contexts.checkRunCountsByState ?? []), ...(rollup?.contexts.statusContextCountsByState ?? [])]
  const failed = counts.filter(one => FAILED.test(one.state)).reduce((sum, one) => sum + one.count, 0)

  return {
    number: node.number,
    state: node.state,
    isDraft: node.isDraft,
    url: node.url,
    checks: !rollup ? '' : /^(FAILURE|ERROR)$/.test(rollup.state) ? 'failed' : rollup.state === 'SUCCESS' ? 'passed' : 'running',
    failed,
    review: node.reviewDecision === 'APPROVED' ? 'approved' : node.reviewDecision === 'CHANGES_REQUESTED' ? 'changes' : '',
    isConflicting: node.mergeable === 'CONFLICTING',
  }
}

/** The PR of each branch, merged and closed ones too. */
export async function readPullInfo(run: Run, branches: string[]) {
  const infos: Record<string, PullInfo> = {}
  for (let at = 0; at < branches.length; at += BRANCHES_PER_QUERY) {
    const part = branches.slice(at, at + BRANCHES_PER_QUERY)
    const ran = await run(['gh', 'api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${pullQuery(part)}`])
    if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n')[0] || 'gh api failed')
    const { repository } = (JSON.parse(ran.stdout) as { data: { repository: Record<string, { nodes: Node[] }> } }).data
    part.forEach((name, i) => {
      const info = pullInfo(repository[`p${i}`]?.nodes ?? [])
      if (info) infos[name] = info
    })
  }

  return infos
}
