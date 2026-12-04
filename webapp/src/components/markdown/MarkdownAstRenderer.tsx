import { createElement, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import clsx from 'clsx'
import type {
  BlockContent,
  DefinitionContent,
  List as ListNode,
  PhrasingContent,
  Root,
  Table as TableNode,
} from 'mdast'
import { CitationLink } from '../search/CitationLink.js'
import { CodeBlock } from './CodeBlock.js'
import { fenceValue } from './fenceValue.js'
import { readCardJson } from './cardJson.js'
import { cardKind } from './cardKind.js'
import { MapBlock } from './MapBlock.js'
import { PhotoAnnotation } from './PhotoAnnotation.js'

/** Block names a model may leave as a bare paragraph by mistake. */
const BLOCK_NAMES = new Set([
  'chart', 'callout', 'compare', 'timeline', 'gallery', 'stat', 'spec',
  'place', 'hours', 'flow', 'mermaid', 'map', 'transit', 'infographic', 'architecture', 'photoannotation',
])
import { PlaceCard } from './PlaceCard.js'
import { TransitCard } from './TransitCard.js'
import { InfographicCard } from './InfographicCard.js'
import { ArchitectureCard } from './ArchitectureCard.js'
import { HoursCard } from './HoursCard.js'
import { FlowCard } from './FlowCard.js'
import {
  CalloutCard,
  ChartCard,
  CompareCard,
  GalleryCard,
  SpecCard,
  FlightCard,
  StatCard,
  TimelineCard,
} from './ExtraCards.js'
import { ImageAsLink, Link } from './Link.js'
import { InlineMath, MathBlock } from './MathFormula.js'

const Html = memo(function Html({ value }: { value: string }) {
  if (/^<br\s*\/?>$/i.test(value)) {
    return <br />
  }
  return <span className="ds-markdown-html">{value}</span>
})

const List = memo(function List({ node, loading }: { node: ListNode; loading: boolean }) {
  const ListTag = node.ordered ? 'ol' : 'ul'
  return (
    <ListTag start={node.ordered ? node.start || undefined : undefined}>
      {node.children.map((child, index) => {
        // GFM: task item 的 checked 为 boolean；普通 listItem 为 null
        const checked = child.checked
        const isTaskItem = typeof checked === 'boolean'
        return (
          <li key={index} className={isTaskItem ? 'ds-markdown-task-list-item' : undefined}>
            {isTaskItem ? (
              // □ U+25A1 / ☑ U+2611
              <span className="ds-markdown-task-checkbox">{checked ? '☑  ' : '□  '}</span>
            ) : null}
            <MarkdownBlockContentOrDefinitionContent nodes={child.children} loading={loading} />
          </li>
        )
      })}
    </ListTag>
  )
})

const Table = memo(function Table({ node }: { node: TableNode }) {
  const columnCount = node.children[0]?.children.length
  return (
    <div className="markdown-table-wrapper">
      <table>
        {node.children[0] ? (
          <thead>
            <tr>
              {node.children[0].children.map((cell, cellIndex) => {
                return (
                  <th key={cellIndex}>
                    <MarkdownPhrasingContent nodes={cell.children} />
                  </th>
                )
              })}
            </tr>
          </thead>
        ) : null}
        {node.children[1] ? (
          <tbody>
            {node.children.slice(1).map((row, rowIndex) => {
              const curColumnCount = row.children.length || 0
              return (
                <tr key={rowIndex}>
                  {row.children.map((cell, cellIndex) => {
                    return (
                      <td key={cellIndex}>
                        <MarkdownPhrasingContent nodes={cell.children} />
                      </td>
                    )
                  })}
                  {/* 补齐到列数 */}
                  {Array.from({ length: columnCount - curColumnCount }).map((_, idx) => (
                    <td key={`ptd_${idx}`} />
                  ))}
                </tr>
              )
            })}
          </tbody>
        ) : null}
      </table>
    </div>
  )
})

const MarkdownPhrasingContent = memo(function MarkdownPhrasingContent({
  nodes,
}: {
  nodes: PhrasingContent[]
}) {
  return (
    <>
      {nodes.map((node, index) => {
        return <MarkdownPhrasingContentItem key={index} node={node} />
      })}
    </>
  )
})

const MarkdownPhrasingContentItem = memo(function MarkdownPhrasingContentItem({
  node,
}: {
  node: PhrasingContent
}) {
  switch (node.type) {
    case 'inlineMath':
      return <InlineMath value={node.value} />
    case 'break':
      return <br />
    case 'emphasis':
      return (
        <em>
          <MarkdownPhrasingContent nodes={node.children} />
        </em>
      )
    case 'image':
      return <ImageAsLink node={node} />
    case 'html':
      return <Html value={node.value} />
    case 'inlineCode':
      return <code>{node.value}</code>
    case 'link':
      return (
        <Link node={node}>
          <MarkdownPhrasingContent nodes={node.children} />
        </Link>
      )
    case 'strong':
      return (
        <strong>
          <MarkdownPhrasingContent nodes={node.children} />
        </strong>
      )
    case 'text':
      return <TextContent>{node.value}</TextContent>
    case 'citation':
      return <CitationLink source={node.source} />
    default:
      // 删除线、脚注、引用式链接已在解析时换成文本
      return null
  }
})

/** 段落的纯文字：用来认出「_Answered in …_」这类应用读数 */
const phrasingText = (node: PhrasingContent): string =>
  node.type === 'text'
    ? node.value
    : 'children' in node
      ? node.children.map(phrasingText).join('')
      : ''

/** 回答末尾的时间页脚（整段只有一句 _Answered in …_）：是应用读数，不是正文 */
const isAnswerFooter = (node: Extract<BlockContent, { type: 'paragraph' }>): boolean =>
  node.children.length === 1 &&
  node.children[0].type === 'emphasis' &&
  /^Answered in /.test(phrasingText(node.children[0]).trim())

// 按 \n 拆行插 <br>：源文每个换行（含软换行）都渲染为视觉换行
const TextContent = memo(function TextContent({ children }: { children: string }) {
  const result: ReactNode[] = []
  children.split(/\r?\n/).forEach((line, index) => {
    result.push(<span key={index + 's'}>{line}</span>, <br key={index + 'br'} />)
  })
  result.pop()
  return result
})

const MarkdownBlockContentOrDefinitionContent = memo(
  function MarkdownBlockContentOrDefinitionContent({
    nodes,
    loading,
  }: {
    nodes: Array<BlockContent | DefinitionContent>
    loading: boolean
  }) {
    return nodes.map((node, index) => {
      switch (node.type) {
        case 'math':
          return <MathBlock key={index} value={node.value} />
        case 'thematicBreak':
          return <hr key={index} />
        case 'blockquote':
          return (
            <blockquote key={index}>
              <MarkdownBlockContentOrDefinitionContent nodes={node.children} loading={loading} />
            </blockquote>
          )
        case 'html':
          return <Html key={index} value={node.value} />
        case 'heading':
          return node.children.length === 0
            ? null
            : createElement(
                `h${node.depth}`,
                { key: index },
                <MarkdownPhrasingContent nodes={node.children} />
              )
        case 'paragraph': {
          // A model sometimes writes the block name as its own paragraph
          // ("chart", then a table) instead of opening a fenced block. A
          // paragraph that is only a block name is a botched opener, not prose.
          const only = node.children.length === 1 && node.children[0].type === 'text' ? node.children[0].value.trim().toLowerCase().replace(/:$/, '') : ''
          if (BLOCK_NAMES.has(only)) return null
          return (
            <p
              key={index}
              className={clsx('ds-markdown-paragraph', isAnswerFooter(node) && 'ds-answer-footer')}
            >
              <MarkdownPhrasingContent nodes={node.children} />
            </p>
          )
        }
        case 'code':
          // `map`, `place` and `hours` are the engine's markers for things the
          // client draws. They must never surface as code blocks. A model can
          // put the JSON on the fence line itself; `fenceValue` accepts both.
          const cardValue = fenceValue(node.value, node.meta)
          // A model that writes the document JSON instead of calling the tool
          // used to print the whole payload as a code block. Show a link when
          // one exists, and a short note otherwise.
          if (node.lang === 'document' || node.lang === 'pdf') {
            const parsed = readCardJson(cardValue)
            const url = typeof parsed?.url === 'string' ? parsed.url : ''
            const name = typeof parsed?.filename === 'string' ? parsed.filename : 'document'
            return url ? (
              <p className="ds-document-download">
                <a href={url} target="_blank" rel="noreferrer">
                  Download {name}
                </a>
              </p>
            ) : (
              <p className="ds-document-download">
                This document block was not generated. Ask again and it will be produced as a file.
              </p>
            )
          }
          if (node.lang === 'photoannotation') {
            return loading ? null : <PhotoAnnotation key={index} value={cardValue} />
          }
          if (node.lang === 'map') {
            return <MapBlock key={index} value={cardValue} />
          }
          if (node.lang === 'place') {
            return <PlaceCard key={index} value={cardValue} />
          }
          if (node.lang === 'hours') {
            return <HoursCard key={index} value={cardValue} />
          }
          if (node.lang === 'flow') {
            return <FlowCard key={index} value={cardValue} />
          }
          const cards: Record<string, typeof CompareCard> = {
            compare: CompareCard,
            chart: ChartCard,
            timeline: TimelineCard,
            gallery: GalleryCard,
            stat: StatCard,
            callout: CalloutCard,
            spec: SpecCard,
            flight: FlightCard,
            transit: TransitCard,
            infographic: InfographicCard,
            architecture: ArchitectureCard,
          }
          const Card = node.lang ? cards[node.lang] : undefined
          if (Card) {
            return <Card key={index} value={cardValue} />
          }
          // A model can put card JSON in a ```text (or unlabelled) fence. Draw
          // the card rather than printing raw JSON; an unknown block stays code.
          const plainFence = !node.lang || ['text', 'txt', 'plain', 'plaintext'].includes(node.lang)
          const guessed = plainFence ? cardKind(cardValue) : null
          if (guessed) {
            const byKind: Record<string, typeof CompareCard> = {
              transit: TransitCard,
              flight: FlightCard,
              chart: ChartCard,
              architecture: ArchitectureCard,
              infographic: InfographicCard,
              place: PlaceCard,
              gallery: GalleryCard,
              spec: SpecCard,
              compare: CompareCard,
              timeline: TimelineCard,
              stat: StatCard,
              callout: CalloutCard,
            }
            const Guessed = byKind[guessed]
            if (Guessed) return <Guessed key={index} value={cardValue} />
          }
          return (
            <CodeBlock
              key={index}
              code={cardValue}
              infostring={node.lang || 'text'}
              loading={loading}
            />
          )
        case 'table':
          return <Table node={node} key={index} />
        case 'list':
          return <List key={index} node={node} loading={loading} />
        default:
          // 脚注与定义已在解析时换成段落
          return null
      }
    })
  }
)

export const MarkdownAstRenderer = memo(function MarkdownAstRenderer({
  ast,
  onUpdate,
  className,
  loading = false,
}: {
  ast: Root
  className?: string
  loading?: boolean
  /**
   * layoutEffect 之后触发 -> 进行页面滚动
   */
  onUpdate: () => void
}) {
  const onUpdateRef = useRef<() => void>(() => 0)
  onUpdateRef.current = onUpdate
  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [ast.children])

  return useMemo(
    () => (
      <div className={clsx('ds-markdown', className)}>
        {/* 解析器在根节点下产出块级内容。 */}
        <MarkdownBlockContentOrDefinitionContent
          nodes={ast.children as Array<BlockContent | DefinitionContent>}
          loading={loading}
        />
      </div>
    ),
    [className, ast.children, loading]
  )
})
