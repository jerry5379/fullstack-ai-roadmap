# Day 36 — How LLMs work + calling them from Python (tokens, context, temperature, cost)

> **Goal:** understand what a large language model actually does, then call one safely from Python and predict what each call will cost. · **Time:** ~5 hours · **You will ship:** an "Explain like I'm 10" textbook simplifier on Hugging Face Spaces (or Vercel)

## Why this matters in the real world

Swiggy and Zomato use LLMs to summarise thousands of restaurant reviews into a single line. Banks use them to read loan
documents. Hospitals use them to draft discharge summaries that a doctor then checks. In every case an engineer had to
decide: which model, how many tokens per request, what happens when the model is wrong, and what the monthly bill will be.
A demo that costs ₹2 per call is fine for ten users and a disaster for ten lakh users. Today you learn the mental model
and the arithmetic that separate "I called ChatGPT once" from "I run an AI feature in production".

## Concepts, explained simply

### What an LLM really is: a very good next-word guesser

Imagine a friend who has read every book in your college library a hundred times. You say "The capital of India is" and
they instantly say "New Delhi" — not because they looked it up, but because that continuation appeared so often that it
"feels" right. An LLM is that friend, made of maths.

**The engineer's version:** an LLM is a transformer neural network trained on trillions of tokens to predict a probability
distribution over the next token given all previous tokens. Generation is a loop:

```mermaid
flowchart LR
    A[Prompt tokens] --> B[Transformer: attention over all tokens]
    B --> C[Probabilities for next token]
    C --> D[Pick one token - sampling]
    D --> E{Stop token or max_tokens?}
    E -- no --> A2[Append token to input] --> B
    E -- yes --> F[Return text]
```

Three consequences you must remember:

1. The model **does not look things up** unless you give it the facts (Day 40 RAG) or a tool (Day 42).
2. Output is produced **one token at a time** — that is why streaming (Day 38) is possible and why long answers are slow.
3. After pre-training, models are fine-tuned with human feedback to follow instructions; that's why they answer questions
   instead of just continuing your text.

### Tokens: the unit everything is measured in

A token is a chunk of text — often a word piece. "unbelievable" might be `un` + `believ` + `able`. Hindi, Tamil and code
usually need **more tokens per word** than English, so the same meaning costs more.

**The engineer's version:** a tokenizer (usually byte-pair encoding) maps text to integer IDs from a fixed vocabulary.
Pricing, context limits, rate limits and speed are all in tokens. Each provider has its own tokenizer, so never estimate
Claude tokens with OpenAI's `tiktoken` — use the provider's own counting endpoint. Rough rule for English: 1 token ≈ ¾ of
a word, so 1,000 words ≈ 1,300–1,400 tokens.

### Context window: the model's working memory

The context window is the size of the desk the model works on. Your instructions, the textbook chapter, the chat history
*and* the answer it writes must all fit on the desk at the same time.

**The engineer's version:** `input_tokens + output_tokens ≤ context_window`. Current Claude models have very large windows
(check the models page), but bigger is not free: you pay for every input token on every call, latency grows with input
size, and models attend less reliably to facts buried in the middle of a huge prompt. Good engineers send the *smallest
sufficient* context. `max_tokens` is the cap you set on the output; if the model hits it, the reply is cut off and
`stop_reason == "max_tokens"`.

### Temperature and sampling: how "creative" the guess is

When the model has probabilities like `Delhi 0.92, Mumbai 0.03, ...`, temperature decides how adventurous the pick is.
Low temperature ≈ always take the top choice (good for extraction). High temperature ≈ sometimes take an unusual word
(good for brainstorming, bad for facts).

**The engineer's version:** logits are divided by temperature `T` before softmax. `T → 0` approaches greedy decoding;
`T > 1` flattens the distribution. `top_p` keeps only the smallest set of tokens whose probabilities sum to `p`.
Important 2026 detail: **current Claude models no longer accept `temperature`, `top_p` or `top_k`** — sending them returns
a 400 error. Claude is tuned to sample well by default, and you steer depth and cost with the `effort` setting instead.
Open models (Ollama, Groq) and Gemini still expose temperature, so today's live example shows it there.

### Cost estimation: a worked example

Prices are quoted per **million tokens (MTok)**, separately for input and output. Output is usually ~5× pricier.
Prices below were taken from Anthropic's pricing page in December 2026 — always re-check it before you budget.

| Model | Input $/MTok | Output $/MTok |
|---|---|---|
| `claude-haiku-5-5` | 0.10 | 0.50 |
| `claude-sonnet-5-5` | 2.00 | 10.00 |
| `claude-opus-5-5` | 4.00 | 20.00 |

**Scenario:** 2,000 students each simplify 5 textbook paragraphs a day for 30 days = 300,000 calls/month.
Each call: system prompt 150 tokens + paragraph 450 tokens = **600 input**; answer ≈ **400 output** (thinking tokens,
if any, are billed as output too, so measure real `usage` numbers).

```
Haiku 5.5:  input  300,000 × 600 = 180M tokens × $0.10/M  = $18
            output 300,000 × 400 = 120M tokens × $0.50/M  = $60     → ≈ $78/month
Sonnet 5.5: 180M × $2  + 120M × $10                        → ≈ $1,560/month
Opus 5.5:   180M × $4  + 120M × $20                        → ≈ $3,120/month
```

Same feature, 40× price difference. Lesson: start with the cheapest model that passes your quality checks, cap
`max_tokens`, and keep prompts short. Prompt caching (Day 46) cuts repeated input cost further.

### Hallucination: confident nonsense

If you ask the "read-everything" friend about a book that doesn't exist, they may still answer smoothly. The model is
optimised to produce *plausible* text, not *true* text.

**The engineer's version:** hallucination is fluent output not supported by the input or by reality. It rises when the
question needs facts the model never saw, facts are rare, or the prompt pressures it to answer. Mitigations: give the
source text in context (grounding), allow "I don't know", ask for quotes/citations you can verify (Day 40), use
structured output you can validate (Day 37), and evaluate on a test set (Day 45). For our simplifier, the rule is: *only
use facts from the paragraph given*.

## Live example: build it with me

We build `llm.py`, a tiny **provider-swappable** wrapper. Anthropic is the default; Groq, Ollama and Gemini are free or
free-tier alternatives (check each pricing page — free tiers change).

```bash
mkdir eli10 && cd eli10
uv init --python 3.12
uv add anthropic groq openai google-genai gradio python-dotenv
```

Create `.env` (and add `.env` to `.gitignore` immediately):

```bash
LLM_PROVIDER=anthropic          # anthropic | groq | ollama | gemini
ANTHROPIC_API_KEY=sk-ant-...    # from platform.claude.com — never commit this
# GROQ_API_KEY=...              # console.groq.com
# GEMINI_API_KEY=...            # aistudio.google.com
# OLLAMA_MODEL=llama3.2         # after: ollama pull llama3.2
```

`llm.py`:

```python
"""One function, four providers. Every call returns text + token usage so we can track cost."""
import os
from dataclasses import dataclass

from dotenv import load_dotenv

load_dotenv()  # reads .env into os.environ (does nothing in production where real env vars exist)

PROVIDER = os.environ.get("LLM_PROVIDER", "anthropic")

# $ per million tokens (input, output). Copied from the pricing page — re-check before budgeting.
PRICES = {"claude-haiku-5-5": (0.10, 0.50), "claude-sonnet-5-5": (2.00, 10.00), "claude-opus-5-5": (4.00, 20.00)}


@dataclass
class LLMResult:
    text: str
    input_tokens: int
    output_tokens: int
    model: str

    @property
    def cost_usd(self) -> float:
        inp, out = PRICES.get(self.model, (0.0, 0.0))  # free/local models cost $0 here
        return self.input_tokens / 1e6 * inp + self.output_tokens / 1e6 * out


def complete(system: str, user: str, max_tokens: int = 2000, temperature: float = 0.3) -> LLMResult:
    if PROVIDER == "anthropic":
        import anthropic

        client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY from the environment
        model = os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5")
        resp = client.messages.create(
            model=model,
            max_tokens=max_tokens,              # hard cap on output (includes any thinking tokens)
            system=system,                      # instructions live here, not in the user turn
            messages=[{"role": "user", "content": user}],
            output_config={"effort": "low"},    # simple task: think less, cost less. No temperature on Claude.
        )
        if resp.stop_reason == "max_tokens":
            print("warning: answer was cut off — raise max_tokens")
        text = "".join(b.text for b in resp.content if b.type == "text")  # skip thinking blocks
        return LLMResult(text, resp.usage.input_tokens, resp.usage.output_tokens, model)

    if PROVIDER in ("groq", "ollama"):
        # Both speak the OpenAI Chat Completions format, so one code path serves both.
        from openai import OpenAI

        if PROVIDER == "groq":
            client = OpenAI(base_url="https://api.groq.com/openai/v1", api_key=os.environ["GROQ_API_KEY"])
            model = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")
        else:
            client = OpenAI(base_url="http://localhost:11434/v1", api_key="ollama")  # key required but ignored
            model = os.environ.get("OLLAMA_MODEL", "llama3.2")
        resp = client.chat.completions.create(
            model=model,
            max_tokens=max_tokens,
            temperature=temperature,  # open models still expose sampling controls
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
        )
        u = resp.usage
        return LLMResult(resp.choices[0].message.content, u.prompt_tokens, u.completion_tokens, model)

    if PROVIDER == "gemini":
        from google import genai
        from google.genai import types

        client = genai.Client()  # reads GEMINI_API_KEY
        model = os.environ["GEMINI_MODEL"]  # copy the current id from the Gemini quickstart page
        resp = client.models.generate_content(
            model=model,
            contents=user,
            config=types.GenerateContentConfig(
                system_instruction=system, max_output_tokens=max_tokens, temperature=temperature
            ),
        )
        m = resp.usage_metadata
        return LLMResult(resp.text, m.prompt_token_count, m.candidates_token_count, model)

    raise ValueError(f"unknown LLM_PROVIDER={PROVIDER!r}")
```

`simplify.py` — the actual feature:

```python
import sys

from llm import complete

SYSTEM = """You rewrite school textbook paragraphs for a curious 10-year-old in India.
Rules:
- Use ONLY facts from the paragraph. If something is unclear, say "the book doesn't say".
- Short sentences. Explain every hard word in brackets the first time.
- Add one everyday Indian example (cricket, trains, cooking, festivals) if it helps.
- End with one question the child can answer to check understanding.
- Reply in {language}."""


def simplify(paragraph: str, language: str = "English") -> tuple[str, str]:
    result = complete(SYSTEM.format(language=language), f"<paragraph>\n{paragraph}\n</paragraph>", max_tokens=2000)
    stats = f"{result.model}: {result.input_tokens} in / {result.output_tokens} out ≈ ${result.cost_usd:.5f}"
    return result.text, stats


if __name__ == "__main__":
    text = sys.stdin.read()  # pipe a paragraph in
    answer, stats = simplify(text)
    print(answer, "\n\n---", stats)
```

Run it:

```bash
echo "Photosynthesis is the process by which green plants use sunlight, water and carbon dioxide to produce glucose and oxygen. It takes place in chloroplasts." | uv run simplify.py
```

Expected (wording varies every run):

```
Plants are like tiny kitchens! They take sunlight, water and carbon dioxide (a gas we breathe out)
and cook them into glucose (a kind of sugar that is their food) ...
Question: What three things does a plant need to make its food?

--- claude-haiku-5-5: 212 in / 187 out ≈ $0.00011
```

**See temperature with your own eyes** (needs Ollama or Groq, since Claude ignores it):

```python
# temp_demo.py — same prompt, three temperatures, three samples each
import os
os.environ["LLM_PROVIDER"] = "ollama"
from llm import complete

for t in (0.0, 0.7, 1.5):
    outs = [complete("Answer in 5 words.", "Name a fun monsoon activity.", 30, t).text.strip() for _ in range(3)]
    print(t, outs)
```

At `0.0` the three answers are nearly identical; at `1.5` they diverge and sometimes get weird.

**Count tokens before you send** (Claude, free endpoint):

```python
import anthropic
n = anthropic.Anthropic().messages.count_tokens(
    model="claude-haiku-5-5", messages=[{"role": "user", "content": open("chapter.txt").read()}]
)
print(n.input_tokens)
```

## Today's challenge

**Problem statement:** NCERT-style textbooks are dense. Students in Class 5–7 (and their parents who studied in another
medium) struggle with a paragraph, give up, and memorise without understanding. Build "Explain like I'm 10": paste a
paragraph, choose a language, get a simple explanation plus a check-question — with a visible cost per call.

**Must have:**
- Web UI (Gradio) with paragraph box, language dropdown (English, Hindi, Marathi, Tamil), output box.
- Provider selected by env var; no key in code or Git.
- Show input/output tokens and estimated cost under every answer.
- Reject inputs over ~1,500 words with a friendly message (protects your wallet).
- System prompt forbids invented facts; test it with a paragraph that is deliberately incomplete.

**Stretch goals:**
- "Compare models" toggle that runs Haiku and Sonnet side-by-side with both costs.
- Log every call (timestamp, tokens, cost) to a CSV and show today's total spend.
- Upload a photo of a textbook page (vision input) instead of typing.

## Step-by-step plan

1. Create the project with `uv`, add dependencies, create `.env` and `.gitignore` (`.env`, `.venv/`, `__pycache__/`).
2. Copy `llm.py`; run a one-line test: `uv run python -c "from llm import complete; print(complete('Be brief.','Hi').text)"`.
3. Write `simplify.py`; try 3 paragraphs (science, history, maths word problem). Note token counts.
4. Write the hallucination test: give "Ashoka ruled from Pataliputra." and ask the child-question about his children.
   The answer should say the book doesn't say. If not, tighten the system prompt and retry.
5. Build `app.py` with Gradio:
   ```python
   import gradio as gr
   from simplify import simplify

   def run(paragraph: str, language: str):
       if len(paragraph.split()) > 1500:
           return "That's too long — paste one paragraph at a time.", ""
       return simplify(paragraph, language)

   demo = gr.Interface(
       fn=run,
       inputs=[gr.Textbox(lines=10, label="Textbook paragraph"),
               gr.Dropdown(["English", "Hindi", "Marathi", "Tamil"], value="English", label="Language")],
       outputs=[gr.Markdown(label="Simple version"), gr.Textbox(label="Tokens & cost")],
       title="Explain like I'm 10",
   )
   if __name__ == "__main__":
       demo.launch()
   ```
6. `uv run app.py`, open the local URL, test all four languages. Compare token counts: Hindi output costs more. Why?
7. Fill in a small cost table in your README using your *measured* average tokens, for 100 / 10,000 / 1,000,000 calls.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes > requirements.txt     # Spaces installs from requirements.txt
git init && git add . && git commit -m "ELI10 textbook simplifier"
gh repo create eli10-simplifier --public --source=. --push
```

**Hugging Face Spaces (Gradio SDK):** create a new Space → SDK "Gradio" → push this repo to the Space's Git remote
(or link GitHub). Add a `README.md` front-matter block at the top of the Space's README:

```yaml
---
title: Explain like I'm 10
sdk: gradio
app_file: app.py
---
```

Then in **Settings → Variables and secrets** add `ANTHROPIC_API_KEY` (as a *secret*) and `LLM_PROVIDER` (as a variable).
Secrets become environment variables at runtime, which `anthropic.Anthropic()` reads automatically.

**Vercel alternative:** wrap `simplify()` in a FastAPI endpoint, put a static HTML form in `public/`, and `vc deploy`
(Vercel detects a FastAPI `app` in `app.py`/`main.py`). Set the key with `vercel env add ANTHROPIC_API_KEY`.

**README must contain:** live URL, screenshot, which providers are supported, your measured cost table, the hallucination
test and its result, and "how to run locally" commands.

## How professionals do it (going deeper)

- **Spend limits first.** Set a monthly spend limit in the provider console before you share any link. Add per-user rate
  limits (Day 50). A public demo without limits is an open wallet.
- **Model tiering.** Default to the cheapest model; route only hard requests to bigger ones. Measure quality with an eval
  set (Day 45) instead of vibes.
- **Effort, not temperature, on Claude.** For simple transforms use `output_config={"effort": "low"}`; raise it only when
  measurements show better answers. Effort changes how much the model thinks, which shows up in output tokens.
- **Always read `usage`.** Log `input_tokens`, `output_tokens`, model, latency and request id for every call. That log is
  how you answer "why did the bill triple on Tuesday?".
- **Handle errors by type.** The SDK retries 429/5xx automatically (`max_retries`, default 2). Catch
  `anthropic.RateLimitError`, `anthropic.APIConnectionError`, and `anthropic.APIStatusError` separately; show users a
  friendly message, not a stack trace.
- **Common mistakes:** putting keys in front-end JavaScript (anyone can read them); estimating Claude tokens with
  `tiktoken`; forgetting that `max_tokens` too low truncates answers silently; trusting outputs without a grounding rule.
- **Debugging a weird answer:** print the *exact* prompt you sent. 80% of "the model is dumb" bugs are template bugs
  (empty variable, wrong language placeholder, paragraph missing).

## Check yourself

1. Why does an LLM sometimes give a wrong answer with full confidence?
   <details><summary>Answer</summary>It is trained to produce the most plausible next tokens, not to check truth. If the fact is missing from its training data or the prompt, a fluent but false continuation can still be the most probable one. Grounding text and permission to say "I don't know" reduce this.</details>
2. A Hindi paragraph and its English translation have the same meaning. Why might the Hindi call cost more?
   <details><summary>Answer</summary>Tokenizers are trained mostly on English text, so Devanagari words are split into more tokens. More tokens means more input and output cost and more context used.</details>
3. Your app sends a 50-page PDF as context for every question. What three things get worse?
   <details><summary>Answer</summary>Cost (every input token is billed on every call), latency (more tokens to process), and accuracy (relevant facts get lost in a long context). Retrieval (Day 40) sends only the relevant pages.</details>
4. What happens if you send `temperature=0` to `claude-sonnet-5-5`?
   <details><summary>Answer</summary>The API returns a 400 error: current Claude models removed sampling parameters. Use the `effort` setting and good prompts instead; use temperature only with providers that still support it.</details>
5. Using the table above, estimate the monthly cost on Sonnet 5.5 of 50,000 calls with 1,000 input and 300 output tokens.
   <details><summary>Answer</summary>Input 50M × $2/M = $100; output 15M × $10/M = $150; total ≈ $250/month (before caching or discounts).</details>
6. Your answers end mid-sentence. What do you check first?
   <details><summary>Answer</summary>`stop_reason`. If it is `max_tokens`, the output hit your cap (remember thinking tokens count toward it). Raise `max_tokens` or ask for shorter answers.</details>
7. Why is the system prompt a better place for rules than the user message?
   <details><summary>Answer</summary>The system prompt is the operator's channel: it is separated from user content, applied on every turn, and harder for user text to override. Keeping rules there also keeps the user turn clean for the data being processed.</details>

## Learn more

- [Claude models overview (ids, context windows)](https://platform.claude.com/docs/en/about-claude/models/overview)
- [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)
- [Token counting API](https://platform.claude.com/docs/en/build-with-claude/token-counting)
- [Reduce hallucinations (Anthropic guide)](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations)
- [Ollama OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility) · [Groq OpenAI compatibility](https://console.groq.com/docs/openai)
- [Gradio on Hugging Face Spaces](https://huggingface.co/docs/hub/spaces-sdks-gradio)
