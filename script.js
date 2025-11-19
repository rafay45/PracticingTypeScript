import { getStoreData, searchProductsByEmbedding, generateEmbedding } from "../../app/backend/mongodb.js";
import OpenAI from "openai";

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

// Helper: Format products for OpenAI context
function formatProductsForContext(products) {
  if (!products || products.length === 0) {
    return "No products available in the store.";
  }

  return products.map((p, idx) => {
    const price = p.variants?.[0]?.price || p.price || "Contact for price";
    const desc = p.description ? p.description.replace(/<[^>]*>/g, '').substring(0, 200) : "No description";

    return `${idx + 1}. **${p.title}**
   Price: ${price} USD
   Description: ${desc}
   Handle: ${p.handle}`;
  }).join('\n\n');
}

// Note: Language detection is now handled by OpenAI automatically!
// OpenAI will detect the user's language and respond in the same language

// Helper: Get store info formatted for context
function formatStoreContext(store) {
  return `
Store Name: ${store.storeInfo?.name || 'Unknown'}
Store Email: ${store.storeInfo?.email || 'unknown@store.com'}
Currency: ${store.storeInfo?.currency || 'USD'}
Total Products: ${store.products?.length || 0}
FAQs Available: ${store.faqs?.length || 0}`;
}

// Helper: Format FAQs for context
function formatFAQsForContext(faqs) {
  if (!faqs || faqs.length === 0) {
    return "No FAQs available.";
  }

  return faqs.slice(0, 10).map((faq, idx) => {
    return `Q${idx + 1}: ${faq.question}\nA: ${faq.answer.substring(0, 200)}...`;
  }).join('\n\n');
}

// Main handler
export const handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS, PUT, DELETE",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers };
  }

  try {
    console.log("📥 RAG Chat request received");

    // Handle GET requests
    if (event.httpMethod === "GET") {
      return {
        statusCode: 200,
        headers: { ...headers, "Content-Type": "text/html" },
        body: `
          <!DOCTYPE html>
          <html>
          <head>
            <title>ShopBot - AI Powered Chat</title>
            <style>
              body { font-family: Arial, sans-serif; max-width: 600px; margin: 50px auto; padding: 20px; }
              .endpoint { background: #f5f5f5; padding: 15px; border-radius: 5px; margin: 10px 0; }
              code { background: #e8e8e8; padding: 2px 6px; border-radius: 3px; }
            </style>
          </head>
          <body>
            <h1>🤖 ShopBot - AI Powered Chat API</h1>
            <p>Fully AI-powered e-commerce assistant using OpenAI + Embeddings</p>
            <div class="endpoint">
              <h3>📡 API Usage</h3>
              <p><strong>Method:</strong> POST</p>
              <p><strong>Body:</strong></p>
              <pre><code>{
  "message": "Mujhe red shoes chahiyye",
  "shopDomain": "example.myshopify.com"
}</code></pre>
            </div>
          </body>
          </html>
        `
      };
    }

    if (!event.body) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ type: "error", data: "Missing request body" }),
      };
    }

    let message, shopDomain;
    try {
      ({ message, shopDomain } = JSON.parse(event.body));
    } catch (parseError) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ type: "error", data: "Invalid JSON" }),
      };
    }

    if (!shopDomain || !message) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ type: "error", data: "Missing shopDomain or message" }),
      };
    }

    console.log(`🔍 Processing message for ${shopDomain}`);
    console.log(`💬 User message: "${message}"`);

    // Get store data
    const store = await getStoreData(shopDomain);
    if (!store) {
      return {
        statusCode: 404,
        headers,
        body: JSON.stringify({ type: "error", data: "Store not found" }),
      };
    }

    console.log(`✅ Store found: ${store.storeInfo?.name}`);
    console.log(`🌐 Language detection: OpenAI will detect automatically`);

    // ============ RAG FLOW ============
    // Step 1: Retrieve relevant products using embeddings
    console.log(`🔍 Retrieving relevant products using embeddings...`);

    let relevantProducts = [];
    try {
      const searchResult = await searchProductsByEmbedding(
        shopDomain,
        message,
        0.25 // Very low threshold to show more products
      );

      relevantProducts = searchResult.products.slice(0, 20); // Top 20 products
      console.log(`✅ Found ${relevantProducts.length} relevant products via embedding`);
    } catch (searchErr) {
      console.warn(`⚠️ Embedding search failed: ${searchErr.message}`);
      relevantProducts = [];
    }

    // Fallback: If no products found, show top products from store
    if (relevantProducts.length === 0 && store.products && store.products.length > 0) {
      console.log(`⚠️ No relevant products found, showing store products`);
      relevantProducts = store.products.slice(0, 20);
    }

    // Final check: ensure we have products
    if (relevantProducts.length === 0) {
      console.warn(`❌ No products available in store`);
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          type: "ai",
          data: "Sorry, no products are available at the moment."
        }),
      };
    }

    // Step 2: Build context for OpenAI
    const productsContext = formatProductsForContext(relevantProducts);
    const faqsContext = formatFAQsForContext(store.faqs);
    const storeContext = formatStoreContext(store);

    console.log(`📦 Context built: ${relevantProducts.length} products, ${store.faqs?.length || 0} FAQs`);

    // Step 3: Create system prompt
    // OpenAI will automatically detect the customer's language and respond in that language
    const systemPrompt = `You are a friendly AI shopping assistant for "${store.storeInfo?.name}".

STORE DETAILS:
${storeContext}

AVAILABLE PRODUCTS:
${productsContext}

FREQUENTLY ASKED QUESTIONS:
${faqsContext}

CRITICAL INSTRUCTIONS:

🔴 MOST IMPORTANT - LANGUAGE MATCHING:
Detect the EXACT language of the user's message and respond ONLY in that language!
- If message is in English → Reply ONLY in English
- If message is in Urdu → Reply ONLY in Urdu
- If message is in Chinese → Reply ONLY in Chinese
- NEVER MIX LANGUAGES
- NEVER respond in a different language than the user's message
- Look at the script/characters of the message to determine language

OTHER INSTRUCTIONS:
1. KEEP RESPONSE SHORT: Maximum 3-4 lines only!
2. Do NOT include prices or detailed descriptions in your message
3. Just mention product names briefly
4. Product details will be shown in cards below
5. Be friendly and conversational
6. For "show products", "trending", "best", recommend top products from list

CURRENCY RULE:
- ALWAYS use the store's currency: ${store.storeInfo?.currency || 'USD'}
- When asking about currency, tell them: "You'll be paying in ${store.storeInfo?.currency}"
- NEVER say hardcoded currency

RESPONSE FORMAT:
- 3-4 lines maximum
- Match user's language exactly
- Product cards will show details
- Never write long explanations`;

    console.log(`📝 System prompt ready, length: ${systemPrompt.length}`);

    // Step 4: Call OpenAI
    console.log(`🤖 Calling OpenAI with RAG context...`);

    const response = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: systemPrompt
        },
        {
          role: "user",
          content: message
        }
      ],
      temperature: 0.7,
      max_tokens: 200, // Limited to keep response short (3-4 lines)
    });

    const aiResponse = response.choices?.[0]?.message?.content;

    if (!aiResponse) {
      console.warn("⚠️ Empty response from OpenAI");
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          type: "ai",
          data: "Sorry, I couldn't generate a response. Please try again."
        }),
      };
    }

    console.log(`✅ OpenAI response generated`);
    console.log(`📤 Response preview: ${aiResponse.substring(0, 100)}...`);
    console.log(`🌍 OpenAI automatically detected language and responded in customer's language`);

    // Step 5: Extract products to show in cards
    // Strategy: Show products if user asks for "products", "trending", "best" OR mentioned in response
    const lowerMessage = message.toLowerCase();
    const lowerResponse = aiResponse.toLowerCase();

    // Check if user is asking for products/trending/best/show/any product query
    // Match: "show", "trending", "best", "popular", "top", "recommend", or asking for specific items
    const isProductQuery = /show|trending|best|popular|top|recommend|display|list/i.test(lowerMessage);

    let productsToShow = [];

    if (isProductQuery) {
      // User asked for products - show top relevant products
      productsToShow = relevantProducts.slice(0, 4); // Show 4 products
      console.log(`📦 Product query detected - showing top 4 products`);
    } else {
      // Show only mentioned products
      productsToShow = relevantProducts.filter(p =>
        lowerResponse.includes(p.title.toLowerCase())
      ).slice(0, 4);
      console.log(`🔗 Mentioned products: ${productsToShow.length}`);
    }

    // Step 6: Return response
    const responseData = {
      type: "ai",
      data: aiResponse,
      // Include product cards if we found any to show
      ...(productsToShow.length > 0 && {
        products: productsToShow.map(p => ({
          id: p.id,
          title: p.title,
          description: p.body_html || p.description || "",
          price: p.variants?.[0]?.price || p.price || "0.00",
          image: p.image?.src || "",
          buyUrl: `https://${shopDomain}/products/${p.handle}`,
          cartUrl: `https://${shopDomain}/cart/add.js`,
          variantId: p.variants?.[0]?.id || null,
          quickBuyUrl: `https://${shopDomain}/cart/${p.variants?.[0]?.id}:1`,
          variants: p.variants || [],
        }))
      })
    };

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify(responseData),
    };

  } catch (error) {
    console.error("❌ Chat error:", error);
    console.error("Error details:", {
      message: error.message,
      status: error.status,
      type: error.type,
    });

    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        type: "error",
        data: error.message || "Server error occurred"
      }),
    };
  }
};