/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

const script = path.resolve(import.meta.dirname, '../nginx/30-mailroom-head.sh')
const dir = mkdtempSync(path.join(tmpdir(), 'mailroom-head-'))
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** What the script writes for the container's MAILROOM_DEPLOY_ENV (undefined: not set). */
function written(deployEnv: string | undefined): string {
  const conf = path.join(dir, 'head.conf')
  const env: NodeJS.ProcessEnv = { PATH: process.env['PATH'], MAILROOM_HEAD_CONF: conf }
  if (deployEnv !== undefined) env['MAILROOM_DEPLOY_ENV'] = deployEnv
  execFileSync('sh', [script], { env })
  return readFileSync(conf, 'utf8')
}

describe("nginx's choice of the head's manifest and icons", () => {
  it.each(['staging', ' Staging ', 'preview'])("is staging's on %j, as the deploy banner shows one", (deployEnv) => {
    expect(written(deployEnv)).toBe('map "" $mailroom_head { default "-staging"; }\n')
  })

  it.each([undefined, '', 'production', 'development'])("is production's on %j", (deployEnv) => {
    expect(written(deployEnv)).toBe('map "" $mailroom_head { default ""; }\n')
  })

  it('never writes the value it was given', () => {
    expect(written('x"; } server { listen 1; } #')).toBe('map "" $mailroom_head { default "-staging"; }\n')
  })
})
