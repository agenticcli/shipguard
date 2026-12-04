/**
 * Precision (Dec 2026): `FROM <stage alias>` and `FROM ${ARG}` are not unpinned images. fp-* fired on 0.13.x and
 * must not now; tp-* must keep firing.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { deploymentCheck } from '../../src/checks/deployment.js'

const policy: Policy = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: [],
  ignore: { paths: [] },
  report: { output: '.shipguard/reports/latest.md', format: 'markdown' },
} as unknown as Policy

const unpinned = (dockerfile: string): string[] => {
  const f: FileInfo = { path: '/p/Dockerfile', relativePath: 'Dockerfile', content: dockerfile }
  return deploymentCheck.run([f], policy).filter((x) => x.id === 'deployment_docker_unpinned_image').map((x) => x.title)
}

describe('docker unpinned image: false alarms that must not fire', () => {
  it('fp-001: stages built on a pinned stage', () => {
    expect(unpinned('FROM node:20-alpine AS base\nFROM base AS deps\nFROM deps AS build\nCMD ["node"]\n')).toEqual([])
  })

  it('fp-002: --platform on a pinned stage, then a stage alias', () => {
    expect(unpinned('FROM --platform=$BUILDPLATFORM golang:1.22 AS b\nFROM b AS c\n')).toEqual([])
  })

  it('fp-003: FROM ${BASE} with a pinned ARG default, and with no default (pinned by the build command)', () => {
    expect(unpinned('ARG BASE=node:20\nFROM ${BASE}\n')).toEqual([])
    expect(unpinned('ARG BASE\nFROM ${BASE}\n')).toEqual([])
  })
})

describe('docker unpinned image: real cases that must still fire', () => {
  it('tp-001: an untagged image', () => {
    expect(unpinned('FROM node\n')).toHaveLength(1)
  })

  it('tp-002: :latest', () => {
    expect(unpinned('FROM python:latest\n')).toHaveLength(1)
  })

  it('tp-003: an unpinned base used through a stage alias is reported once, on the real FROM', () => {
    const titles = unpinned('FROM ubuntu AS base\nFROM base AS final\n')
    expect(titles).toHaveLength(1)
    expect(titles[0]).toContain('ubuntu')
  })

  it('tp-004: FROM ${BASE} whose ARG default is :latest still fires', () => {
    expect(unpinned('ARG BASE=node:latest\nFROM ${BASE}\n')).toHaveLength(1)
  })

  it('guard: a digest-pinned image is not flagged', () => {
    expect(unpinned(`FROM node@sha256:${'a'.repeat(64)}\n`)).toEqual([])
  })
})
