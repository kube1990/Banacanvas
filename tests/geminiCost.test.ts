import {describe,it,expect} from 'vitest'
import {geminiCostBreakdown,formatGeminiCost} from '../src/geminiCost'
describe('Gemini cost breakdown',()=>{
  const pricing={inputText:1.5,outputText:7.5,outputImage:30}
  it('separates image, thinking and input from possible search fees',()=>{
    const c=geminiCostBreakdown(pricing,{input:1000,toolInput:200,output:1120,image:1120,thoughts:2000,searchCount:2})!
    expect(c.image).toBeCloseTo(.0336)
    expect(c.thinking).toBeCloseTo(.015)
    expect(c.tokenTotal).toBeCloseTo(.0504)
    expect(c.searchMax).toBeCloseTo(.028)
    expect(formatGeminiCost(c).join(' ')).toContain('depending on remaining free quota')
  })
  it('does not treat missing search count as zero billed queries',()=>{
    const c=geminiCostBreakdown(pricing,{input:0,toolInput:0,output:1120,image:1120,thoughts:0})!
    expect(c.searchMax).toBeUndefined()
  })
})
