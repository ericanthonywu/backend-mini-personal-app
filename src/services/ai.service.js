'use strict';

const env = require('../config/env');

const FALLBACK_MODELS = [
  env.GEMINI_MODEL || 'gemini-4-hydrogen',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
];

// Unique set of models to try
const MODEL_CANDIDATES = Array.from(new Set(FALLBACK_MODELS.filter(Boolean)));

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class AiService {
  /**
   * Raw invocation to Google AI Studio Gemini API with model fallback and JSON parsing.
   *
   * @param {string} prompt
   * @param {Object} [options]
   * @param {boolean} [options.json=true]
   * @param {number} [options.temperature=0.2]
   * @returns {Promise<any>}
   */
  static async callGemini(prompt, { json = true, temperature = 0.2 } = {}) {
    // Safety guard: Never make live external network requests to Gemini during tests
    if (env.NODE_ENV === 'test' || process.env.NODE_ENV === 'test') {
      if (json) {
        return {
          categoryId: null,
          categoryName: null,
          confidence: 0,
          reasoning: 'Test environment mocked response',
          reply: 'Test environment advisor reply',
          suggestions: ['Test suggestion 1', 'Test suggestion 2'],
          healthScore: 'healthy',
          summary: 'Test summary in mock test mode',
          keyInsights: ['Test insight 1'],
          recommendations: ['Test recommendation 1'],
        };
      }
      return 'Test response in mock test mode';
    }

    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured in backend environment');
    }

    let lastError = null;

    for (const model of MODEL_CANDIDATES) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

      const requestBody = {
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          temperature,
        },
      };

      if (json) {
        requestBody.generationConfig.responseMimeType = 'application/json';
      }

      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody),
          });

          if (!response.ok) {
            const errText = await response.text().catch(() => '');
            if (response.status === 503 && attempt < 2) {
              console.warn(`[ai-service] Model ${model} returned HTTP 503. Retrying in 1000ms...`);
              await delay(1000);
              continue;
            }
            lastError = new Error(`Gemini model ${model} HTTP ${response.status}: ${errText}`);
            console.warn(`[ai-service] Model ${model} failed with status ${response.status}. Trying next candidate...`);
            break; // Move to next candidate model immediately
          }

          const data = await response.json();
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (!text) {
            lastError = new Error(`Empty response from Gemini model ${model}`);
            break;
          }

          if (json) {
            try {
              // Clean markdown code blocks if present
              const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
              return JSON.parse(cleaned);
            } catch (parseErr) {
              console.warn('[ai-service] Failed to parse JSON response from Gemini, raw text:', text);
              throw new Error(`Invalid JSON returned by Gemini: ${parseErr.message}`);
            }
          }

          return text;
        } catch (err) {
          lastError = err;
          console.warn(`[ai-service] Error calling model ${model} (attempt ${attempt}):`, err.message);
        }
      }
    }

    throw lastError || new Error('All Gemini model candidates failed');
  }

  /**
   * Auto-categorize a transaction using AI based on scraped email information,
   * merchant name, notes, amount, and existing categories.
   *
   * @param {Object} params
   * @param {string} params.merchant
   * @param {number} params.amount
   * @param {string} [params.transactionType]
   * @param {string} [params.notes]
   * @param {string} [params.rawEmailSnippet]
   * @param {Array<{ id: string, name: string }>} params.categories
   * @returns {Promise<{ categoryId: string|null, categoryName: string|null, confidence: number, reasoning: string }>}
   */
  static async categorizeTransaction({ merchant, amount, transactionType, notes, rawEmailSnippet, categories = [] }) {
    if (!categories || categories.length === 0) {
      return { categoryId: null, categoryName: null, confidence: 0, reasoning: 'No categories available' };
    }

    const categoryListStr = categories.map((c) => `- "${c.name}" (ID: ${c.id})`).join('\n');

    const prompt = `You are an expert AI financial classifier for an Indonesian personal credit card expense tracker (BCA Credit Card).
A new transaction was scraped and parsed from an email notification:

Merchant / Payee: "${merchant || 'Unknown'}"
Transaction Amount: Rp ${Number(amount || 0).toLocaleString('id-ID')}
Transaction Type: "${transactionType || 'Credit Card'}"
Notes / Raw Context: "${notes || ''}"
${rawEmailSnippet ? `Scraped Email Context Snippet: "${rawEmailSnippet.substring(0, 500)}"` : ''}

Available Categories in the user's budget app:
${categoryListStr}

Common Indonesian & travel context clues:
- "GOPAY", "GRABFOOD", "SHOPEEFOOD", "STARBUCKS", "KFC", "MCDONALD", "KOPI", "BAKMI", "RESTORAN" -> Food
- "TOKOPEDIA", "SHOPEE", "TIKTOK SHOP", "ZALORA", "BLIBLI" -> Online Shopping (or Online Groceries if specific grocery merchant)
- "SUPERINDO", "ALFAMART", "INDOMARET", "HYPERMART", "FARMERS MARKET", "RANCH MARKET", "GRAND LUCKY", "HERO" -> Groceries (Offline Groceries or Online Groceries)
- "GARUDA", "AIRASIA", "LION AIR", "BATIK AIR", "SINGAPORE AIR", "TRAVELOKA", "TIKET.COM", "AGODA", "BOOKING.COM", "AIRBNB", "HOTEL", "RESORT", "KAI", "WHOOSH", "AIRPORT", "LOUNGE", "DUTY FREE", "SUICA", "PASMO", "JR EAST" -> Travel
- "PLN", "TELKOM", "INDIHOME", "BPJS", "PBB", "PULSA" -> Bills / Utilities
- "SHELL", "PERTAMINA", "BLUEBIRD", "MAXIM", "KRL", "MRT", "PARKIR" -> Transport

Task:
Analyze the transaction and select the SINGLE best category from the available categories list above.
Return a valid JSON object matching this schema:
{
  "categoryId": "<the exact matching category ID from the list, or null if no appropriate fit>",
  "categoryName": "<the exact name of the selected category>",
  "confidence": <number between 0.0 and 1.0 indicating confidence>,
  "reasoning": "<short English explanation of why this category was selected>"
}`;

    try {
      const result = await this.callGemini(prompt, { json: true, temperature: 0.1 });
      
      // Verify that categoryId matches an existing category
      const matched = categories.find((c) => c.id === result.categoryId || c.name.toLowerCase() === (result.categoryName || '').toLowerCase());
      if (matched) {
        return {
          categoryId: matched.id,
          categoryName: matched.name,
          confidence: typeof result.confidence === 'number' ? result.confidence : 0.85,
          reasoning: result.reasoning || `Auto-categorized as ${matched.name}`,
        };
      }

      // If categoryId wasn't exact, check if "Others" exists
      const others = categories.find((c) => c.name.toLowerCase() === 'others' || c.name.toLowerCase() === 'lainnya');
      return {
        categoryId: others ? others.id : null,
        categoryName: others ? others.name : null,
        confidence: 0.5,
        reasoning: result.reasoning || 'Categorized as general/others',
      };
    } catch (err) {
      console.error('[ai-service] Error during categorization:', err.message);
      return {
        categoryId: null,
        categoryName: null,
        confidence: 0,
        reasoning: `AI categorization failed: ${err.message}`,
      };
    }
  }

  /**
   * Generate an executive financial summary of whole expenses.
   *
   * @param {Object} data
   * @param {string} [data.period='this_month']
   * @param {number} data.totalSpent
   * @param {number} data.totalCount
   * @param {Array} data.categoryBreakdown
   * @param {Array} data.topMerchants
   * @param {Object} [data.budget]
   * @param {Array} [data.recentTransactions]
   * @returns {Promise<{ summary: string, healthScore: 'healthy'|'caution'|'critical', keyInsights: string[], recommendations: string[], generatedAt: string }>}
   */
  static async generateExpenseSummary(data) {
    const {
      period = 'This Month',
      totalSpent = 0,
      totalCount = 0,
      categoryBreakdown = [],
      topMerchants = [],
      budget = null,
      recentTransactions = [],
    } = data;

    const breakdownText = categoryBreakdown.map((c) =>
      `- ${c.categoryName}: Rp ${Number(c.totalAmount || 0).toLocaleString('id-ID')} (${c.percentage || 0}%, ${c.transactionCount || 0} transactions)`
    ).join('\n') || 'No category data.';

    const merchantsText = topMerchants.map((m) =>
      `- ${m.merchant}: Rp ${Number(m.totalSpent || m.totalAmount || 0).toLocaleString('id-ID')} (${m.count} transactions)`
    ).join('\n') || 'No merchant data.';

    const recentText = recentTransactions.slice(0, 5).map((t) =>
      `- ${t.merchant}: Rp ${Number(t.amount).toLocaleString('id-ID')} (${t.category_name || 'Uncategorized'})`
    ).join('\n') || 'No recent transactions.';

    let budgetText = 'No budget limit configured.';
    if (budget) {
      const budgetAmount = budget.budget || 0;
      const pct = budget.percentUsed || 0;
      budgetText = `Budget Limit: Rp ${Number(budgetAmount).toLocaleString('id-ID')}, Used: ${pct}% (${budget.isOverBudget ? 'OVER BUDGET' : 'Within Limit'})`;
    }

    const prompt = `You are a world-class personal finance advisor reviewing BCA credit card expenses (in IDR / Rp).
Review the following expense data for period "${period}":

TOTAL SPENT: Rp ${Number(totalSpent).toLocaleString('id-ID')} (${totalCount} transactions)
BUDGET STATUS: ${budgetText}

CATEGORY BREAKDOWN:
${breakdownText}

TOP 5 MERCHANTS BY SPEND:
${merchantsText}

RECENT TRANSACTIONS:
${recentText}

Please analyze this spending profile with financial acumen and return a JSON object with this exact structure:
{
  "healthScore": "<'healthy' if spending is well within budget and reasonable, 'caution' if spending is close to budget (75-99%) or elevated, 'critical' if over budget or has excessive impulse spending>",
  "summary": "<A 2-3 paragraph insightful, executive financial narrative written in clear, natural, friendly English. Highlight main expense drivers, compare essentials vs discretionary, note any spending patterns, and summarize overall financial health>",
  "keyInsights": [
    "<Concise English bullet point 1 on biggest spending driver or pattern>",
    "<Concise English bullet point 2 on budget consumption pace>",
    "<Concise English bullet point 3 on merchant frequency or habits>"
  ],
  "recommendations": [
    "<Actionable, practical English tip 1 to optimize spending next period>",
    "<Actionable, practical English tip 2 on specific high-cost category>",
    "<Actionable, practical English tip 3 on financial wellness>"
  ]
}`;

    try {
      const result = await this.callGemini(prompt, { json: true, temperature: 0.3 });
      return {
        healthScore: result.healthScore || 'healthy',
        summary: result.summary || 'Your spending is on track.',
        keyInsights: Array.isArray(result.keyInsights) ? result.keyInsights : [],
        recommendations: Array.isArray(result.recommendations) ? result.recommendations : [],
        generatedAt: new Date().toISOString(),
      };
    } catch (err) {
      console.error('[ai-service] Error generating expense summary:', err.message);
      // Fallback response so user always gets valuable info even if Gemini is unreachable
      const isOver = budget ? budget.isOverBudget : false;
      const topCat = categoryBreakdown[0] ? categoryBreakdown[0].categoryName : 'Others';
      return {
        healthScore: isOver ? 'critical' : 'healthy',
        summary: `Your total spending for ${period} is Rp ${Number(totalSpent).toLocaleString('id-ID')} across ${totalCount} transactions. The largest spending category is ${topCat}. Keep an eye on the balance between essentials and discretionary spending to maintain healthy cash flow.`,
        keyInsights: [
          `Total recorded spending is Rp ${Number(totalSpent).toLocaleString('id-ID')} across ${totalCount} transactions.`,
          `Your top spending category is ${topCat}.`,
          budget ? `Budget utilization is currently at ${budget.percentUsed}%.` : 'Set a budget target for better tracking.',
        ],
        recommendations: [
          'Review transactions in your top category to spot easy recurring savings.',
          'Watch small daily purchases that accumulate quickly over the month.',
          'Pay your credit card balance before the due date to avoid interest charges.',
        ],
        generatedAt: new Date().toISOString(),
      };
    }
  }

  /**
   * Interactive conversational chat with the AI Financial Advisor.
   *
   * @param {Object} params
   * @param {string} params.userMessage
   * @param {Array<{ role: 'user'|'assistant', content: string }>} [params.history=[]]
   * @param {Object} params.financialContext
   * @returns {Promise<{ reply: string, suggestions: string[], timestamp: string }>}
   */
  static async chatWithAdvisor({ userMessage, history = [], financialContext = {} }) {
    const {
      period = 'This Month',
      totalSpent = 0,
      totalCount = 0,
      categories = [],
      topMerchants = [],
      budgetSummary = null,
      recentTransactions = [],
    } = financialContext;

    const breakdownText = (categories || [])
      .map((c) => `- ${c.categoryName}: Rp ${Number(c.totalAmount || 0).toLocaleString('id-ID')} (${c.percentage || 0}%, ${c.transactionCount || 0} transactions)`)
      .join('\n') || 'No category data.';

    const merchantsText = (topMerchants || [])
      .map((m) => `- ${m.merchant}: Rp ${Number(m.totalSpent || m.totalAmount || 0).toLocaleString('id-ID')} (${m.count} transactions)`)
      .join('\n') || 'No merchant data.';

    const recentText = (recentTransactions || [])
      .slice(0, 15)
      .map((t) => {
        const d = t.transaction_date ? new Date(t.transaction_date).toLocaleDateString('en-US') : '';
        return `- [${d}] ${t.merchant}: Rp ${Number(t.amount || 0).toLocaleString('id-ID')} (${t.category_name || 'Uncategorized'})`;
      })
      .join('\n') || 'No recent transactions.';

    let budgetText = 'No budget limits configured.';
    if (budgetSummary) {
      const w = budgetSummary.week;
      const m = budgetSummary.month;
      budgetText = `
- Weekly: Budget Rp ${Number(w?.budget || 0).toLocaleString('id-ID')}, Spent Rp ${Number(w?.realSpent || 0).toLocaleString('id-ID')} (${w?.percentUsed || 0}%, Remaining: Rp ${Number(w?.remaining || 0).toLocaleString('id-ID')}) [${w?.isOverBudget ? 'OVER BUDGET' : 'On Track'}]
- Monthly: Budget Rp ${Number(m?.budget || 0).toLocaleString('id-ID')}, Spent Rp ${Number(m?.realSpent || 0).toLocaleString('id-ID')} (${m?.percentUsed || 0}%, Remaining: Rp ${Number(m?.remaining || 0).toLocaleString('id-ID')}) [${m?.isOverBudget ? 'OVER BUDGET' : 'On Track'}]`.trim();
    }

    let historyText = '';
    if (Array.isArray(history) && history.length > 0) {
      historyText = '\nPREVIOUS CONVERSATION:\n' +
        history
          .slice(-6)
          .map((h) => `${h.role === 'user' ? 'Eric' : 'Advisor'}: ${h.content}`)
          .join('\n') + '\n';
    }

    const prompt = `You are "Eric's AI Personal Financial Advisor" for a tech-savvy user named Eric tracking his BCA credit card expenses (in IDR / Rp).

=== CURRENT FINANCIAL DATA ===
Analysis Period: ${period}
Total Spending: Rp ${Number(totalSpent).toLocaleString('id-ID')} (${totalCount} transactions)

BUDGET STATUS:
${budgetText}

CATEGORY BREAKDOWN:
${breakdownText}

TOP MERCHANTS:
${merchantsText}

LAST 15 TRANSACTIONS:
${recentText}
${historyText}
ERIC'S QUESTION / MESSAGE:
"${userMessage}"

=== RESPONSE GUIDELINES ===
1. Act as a sharp, warm, practical personal financial advisor and wealth coach.
2. Always reply in clear, natural, conversational English.
3. Ground every answer in the real spending data above (cite exact Rp amounts, merchant names, category percentages, or remaining budget where relevant).
4. Provide actionable, practical advice Eric can apply immediately (e.g., daily spending caps, category adjustments, travel budgeting).
5. Even for general questions, tie the answer back to Eric's current financial snapshot.
6. Include 3 relevant, concise follow-up question suggestions in English.

Return pure JSON:
{
  "reply": "<Your full response formatted cleanly in Markdown using bullet points and bold text where helpful>",
  "suggestions": [
    "<Follow-up suggestion 1>",
    "<Follow-up suggestion 2>",
    "<Follow-up suggestion 3>"
  ]
}`;

    try {
      const result = await this.callGemini(prompt, { json: true, temperature: 0.3 });
      return {
        reply: result.reply || 'Sorry, I could not generate a specific analysis right now.',
        suggestions: Array.isArray(result.suggestions) && result.suggestions.length > 0 ? result.suggestions.slice(0, 4) : [
          'How can I save more this week?',
          'How much monthly budget do I have left?',
          'Which category has the highest spending?'
        ],
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      console.error('[ai-service] Error during advisor chat:', err.message);
      return {
        reply: `Hi Eric! Based on your current data, your total spending for this period is Rp ${Number(totalSpent).toLocaleString('id-ID')} across ${totalCount} transactions. Your top category is ${categories[0]?.categoryName || 'Food'}. Feel free to ask anything specific about your budget or merchants.`,
        suggestions: [
          'How is my monthly budget looking?',
          'Which merchants do I spend the most at?',
          'What is a safe daily spend for the rest of the month?'
        ],
        timestamp: new Date().toISOString(),
      };
    }
  }
}

module.exports = AiService;
