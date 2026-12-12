type Pricing = { inputText: number; outputText: number; outputImage: number }
type Tokens = { input: number; toolInput: number; output: number; image: number; thoughts: number; searchCount?: number }
export function geminiCostBreakdown(pricing: Pricing | undefined, tokens: Tokens) {
  if (!pricing) return undefined
  const input = tokens.input * pricing.inputText / 1e6
  const toolInput = tokens.toolInput * pricing.inputText / 1e6
  const image = tokens.image * pricing.outputImage / 1e6
  const text = Math.max(0,tokens.output-tokens.image)*pricing.outputText/1e6
  const thinking = tokens.thoughts*pricing.outputText/1e6
  const tokenTotal=input+toolInput+image+text+thinking
  const searchMax=tokens.searchCount == null ? undefined : tokens.searchCount*0.014
  return { input,toolInput,image,text,thinking,tokenTotal,searchMax,tokens }
}
export function formatGeminiCost(c: NonNullable<ReturnType<typeof geminiCostBreakdown>>) {
  const usd=(n:number)=>'$'+n.toFixed(4)
  return [
    'Token cost estimate (USD; not a bill):',
    'Input: '+c.tokens.input+' tokens · '+usd(c.input),
    'Tool input: '+c.tokens.toolInput+' tokens · '+usd(c.toolInput)+' (if billed at standard input rate)',
    'Image output: '+c.tokens.image+' tokens · '+usd(c.image),
    'Text output: '+usd(c.text),
    'Thinking: '+c.tokens.thoughts+' tokens · '+usd(c.thinking),
    'Token subtotal: '+usd(c.tokenTotal),
    c.searchMax == null ? 'Search fees: not available from usage; excluded.' : 'Search: '+c.tokens.searchCount+' reported queries; '+usd(0)+'–'+usd(c.searchMax)+' depending on remaining free quota (excluded from subtotal).',
    'Actual billing may differ. Check Google AI Studio / Cloud billing.'
  ]
}
