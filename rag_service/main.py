import hashlib
import json
import math
import os
import re
from collections import Counter
from pathlib import Path
from typing import Any

import fitz
import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel

load_dotenv(Path(__file__).resolve().parents[1] / ".env")

os.environ["PATH"] = r"C:\Program Files\Tesseract-OCR;" + os.environ.get("PATH", "")
os.environ.setdefault("TESSDATA_PREFIX", r"C:\Program Files\Tesseract-OCR\tessdata")

DATA_DIR = Path(os.getenv("RAG_DATA_DIR", "./rag_data")).resolve()
SOURCE_PDF_DIR = Path(os.getenv("RAG_PDF_DIR", "./textbooks")).resolve()
PDF_DIR = DATA_DIR / "pdfs"
OCR_DIR = DATA_DIR / "ocr"
SOURCE_PDF_DIR.mkdir(parents=True, exist_ok=True)
PDF_DIR.mkdir(parents=True, exist_ok=True)
OCR_DIR.mkdir(parents=True, exist_ok=True)
MAX_PDF_BYTES = int(os.getenv("MAX_PDF_BYTES", str(100 * 1024 * 1024)))
CHUNK_WORDS = int(os.getenv("RAG_CHUNK_WORDS", "220"))
CHUNK_OVERLAP = int(os.getenv("RAG_CHUNK_OVERLAP", "40"))
TOP_K = int(os.getenv("RAG_TOP_K", "5"))
MIN_RELEVANT_TERMS = int(os.getenv("RAG_MIN_RELEVANT_TERMS", "2"))
MIN_RELEVANCE_SCORE = float(os.getenv("RAG_MIN_RELEVANCE_SCORE", "0.12"))
INDEX_PATH = DATA_DIR / "textbook-index.json"

app = FastAPI(title="VTU Study AI PDF RAG Service")


class ChatRequest(BaseModel):
    messages: list[dict[str, Any]]


def split_page(text: str) -> list[str]:
    words = text.split()
    if not words:
        return []
    step = max(1, CHUNK_WORDS - CHUNK_OVERLAP)
    return [" ".join(words[start : start + CHUNK_WORDS]) for start in range(0, len(words), step)]


def make_chunks(pdf_bytes: bytes) -> list[dict[str, Any]]:
    try:
        document = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception as error:
        raise HTTPException(status_code=400, detail="The uploaded file is not a readable PDF.") from error

    chunks: list[dict[str, Any]] = []
    with document:
        if document.is_encrypted:
            raise HTTPException(status_code=400, detail="Password-protected PDFs are not supported.")
        for page_index, page in enumerate(document):
            page_text = page.get_text("text")
            if not page_text.strip():
                try:
                    text_page = page.get_textpage_ocr(
                        language=os.getenv("RAG_OCR_LANGUAGE", "eng"),
                        dpi=int(os.getenv("RAG_OCR_DPI", "180")),
                    )
                    page_text = page.get_text("text", textpage=text_page)
                except Exception as error:
                    raise HTTPException(
                        status_code=503,
                        detail="This PDF contains scanned pages. Install Tesseract OCR and restart the RAG service to index them.",
                    ) from error
            chunks.extend({"text": chunk, "page": page_index + 1} for chunk in split_page(page_text))
    if not chunks:
        raise HTTPException(
            status_code=422,
            detail="No readable text was found in the PDF, even after OCR.",
        )
    return chunks


def safe_filename(filename: str) -> str:
    basename = Path(filename).name
    cleaned = re.sub(r"[^\w.() -]", "_", basename).strip(" .")
    return cleaned[:180] or "uploaded.pdf"


def load_ocr_sidecar(source_path: Path) -> list[dict[str, Any]] | None:
    sidecar_path = OCR_DIR / f"{source_path.stem}.ocr.txt"
    if not sidecar_path.is_file() or sidecar_path.stat().st_mtime < source_path.stat().st_mtime:
        return None

    sidecar_text = sidecar_path.read_text(encoding="utf-8")
    page_markers = list(re.finditer(r"(?m)^--- PAGE (\d+) ---\r?$", sidecar_text))
    if not page_markers:
        return None

    chunks: list[dict[str, Any]] = []
    for marker_index, marker in enumerate(page_markers):
        next_marker_start = page_markers[marker_index + 1].start() if marker_index + 1 < len(page_markers) else len(sidecar_text)
        page_text = sidecar_text[marker.end() : next_marker_start]
        chunks.extend(
            {"text": chunk, "page": int(marker.group(1))}
            for chunk in split_page(page_text)
        )
    return chunks


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "pdf-rag", "slm_provider": os.getenv("SLM_PROVIDER", "ollama")}


@app.get("/api/documents")
def list_documents() -> dict[str, Any]:
    warnings = index_workspace_pdfs()
    index = load_index()
    documents: dict[str, dict[str, Any]] = {}
    for chunk in index:
        document_id = str(chunk["document_id"])
        entry = documents.setdefault(
            document_id,
            {"id": document_id, "filename": chunk["filename"], "chunks": 0},
        )
        entry["chunks"] += 1
    return {"documents": list(documents.values()), "warnings": warnings}


def load_index() -> list[dict[str, Any]]:
    if not INDEX_PATH.is_file():
        return []
    try:
        return json.loads(INDEX_PATH.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return []


def save_index(index: list[dict[str, Any]]) -> None:
    INDEX_PATH.write_text(json.dumps(index, ensure_ascii=False), encoding="utf-8")


def index_workspace_pdfs() -> list[str]:
    warnings: list[str] = []
    index = load_index()
    indexed_ids = {chunk["document_id"] for chunk in index}
    for source_path in SOURCE_PDF_DIR.glob("*.pdf"):
        try:
            pdf_bytes = source_path.read_bytes()
            if len(pdf_bytes) > MAX_PDF_BYTES:
                warnings.append(f"{source_path.name}: exceeds the configured PDF size limit.")
                continue
            document_id = hashlib.sha256(pdf_bytes).hexdigest()[:24]
            if document_id in indexed_ids:
                continue
            chunks = load_ocr_sidecar(source_path) or make_chunks(pdf_bytes)
            filename = safe_filename(source_path.name)
            for chunk_index, chunk in enumerate(chunks):
                index.append({
                    "chunk_id": f"{document_id}-{chunk_index}",
                    "document_id": document_id,
                    "filename": filename,
                    "page": chunk["page"],
                    "text": chunk["text"],
                })
            (PDF_DIR / f"{document_id}.pdf").write_bytes(pdf_bytes)
            indexed_ids.add(document_id)
        except (OSError, HTTPException) as error:
            warnings.append(f"{source_path.name}: {error}")
    save_index(index)
    return warnings


@app.get("/api/documents/{document_id}/file")
def get_document_file(document_id: str) -> FileResponse:
    pdf_path = PDF_DIR / f"{document_id}.pdf"
    if not re.fullmatch(r"[a-f0-9]{24}", document_id) or not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="Uploaded PDF not found.")
    return FileResponse(pdf_path, media_type="application/pdf", filename=pdf_path.name)


@app.get("/api/documents/{document_id}/pages/{page_number}/image")
def get_document_page_image(document_id: str, page_number: int) -> Response:
    pdf_path = PDF_DIR / f"{document_id}.pdf"
    if not re.fullmatch(r"[a-f0-9]{24}", document_id) or not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="Uploaded PDF not found.")
    try:
        with fitz.open(pdf_path) as document:
            if page_number < 1 or page_number > document.page_count:
                raise HTTPException(status_code=404, detail="PDF page not found.")
            page = document.load_page(page_number - 1)
            scale = min(1.5, 1800 / max(page.rect.width, page.rect.height))
            image = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False).tobytes("png")
    except HTTPException:
        raise
    except Exception as error:
        raise HTTPException(status_code=422, detail="Could not render the requested PDF page.") from error
    return Response(content=image, media_type="image/png")


def tokenize(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


STOPWORDS = {
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for",
    "from", "how", "in", "is", "it", "of", "on", "or", "the", "to", "was", "what",
    "when", "where", "which", "who", "why", "with", "you", "your", "won", "2022",
    "cup", "fifa", "football", "world", "national", "team", "match", "winner",
}


def meaningful_terms(text: str) -> set[str]:
    return {term for term in tokenize(text) if term not in STOPWORDS and len(term) >= 3}


def levenshtein(left: str, right: str) -> int:
    if len(left) < len(right):
        left, right = right, left
    previous = list(range(len(right) + 1))
    for left_index, left_char in enumerate(left, 1):
        current = [left_index]
        for right_index, right_char in enumerate(right, 1):
            current.append(min(current[-1] + 1, previous[right_index] + 1, previous[right_index - 1] + (left_char != right_char)))
        previous = current
    return previous[-1]


def fuzzy_terms(term: str, candidates: set[str]) -> list[str]:
    if len(term) < 4:
        return [term]
    return [candidate for candidate in candidates if levenshtein(term, candidate) <= 2]


SUBJECT_ALIASES = {
    "computer networks": "BCS503 CN.pdf",
    "computer network": "BCS503 CN.pdf",
    "networking": "BCS503 CN.pdf",
    "cn": "BCS503 CN.pdf",
    "bcs503": "BCS503 CN.pdf",

    "computer vision": "BAI515A CV.pdf",
    "computer vision algorithms": "BAI515A CV.pdf",
    "cv": "BAI515A CV.pdf",
    "bai515a": "BAI515A CV.pdf",

    "exploratory data analysis": "BAI515 EDA .pdf",
    "eda": "BAI515 EDA .pdf",
    "bai515": "BAI515 EDA .pdf",

    "theory of computation": "BCS502 TOC.pdf",
    "automata and computability": "BCS502 TOC.pdf",
    "automata theory": "BCS502 TOC.pdf",
    "toc": "BCS502 TOC.pdf",
    "bcs502": "BCS502 TOC.pdf",
}


def retrieve(question: str) -> list[dict[str, Any]]:
    index = load_index()
    if not index:
        return []

    forced_filename = None
    normalized_question = re.sub(r"[^a-z0-9 ]+", " ", question.lower())
    for alias, filename in SUBJECT_ALIASES.items():
        if alias in normalized_question:
            forced_filename = filename
            break

    document_lengths = [len(tokenize(chunk["text"])) for chunk in index]
    average_length = sum(document_lengths) / max(1, len(document_lengths))
    document_frequency: Counter[str] = Counter()
    for chunk, length in zip(index, document_lengths):
        if length:
            document_frequency.update(set(tokenize(chunk["text"])))

    query_terms = meaningful_terms(question)
    index_terms = set()
    for chunk in index:
        index_terms.update(tokenize(chunk["text"]))
    expanded_query_terms: set[str] = set(query_terms)
    for term in query_terms:
        expanded_query_terms.update(fuzzy_terms(term, index_terms))
    scores: list[tuple[float, dict[str, Any]]] = []
    for chunk, length in zip(index, document_lengths):
        frequencies = Counter(tokenize(chunk["text"]))
        score = 0.0
        for term in expanded_query_terms:
            frequency = frequencies[term]
            if not frequency:
                continue
            inverse_document_frequency = math.log(
                1 + (len(index) - document_frequency[term] + 0.5) / (document_frequency[term] + 0.5)
            )
            normalized_frequency = frequency * 2.2 / (
                frequency + 1.2 * (0.25 + 0.75 * length / average_length)
            )
            score += inverse_document_frequency * normalized_frequency
        if score > 0:
            scores.append((score, chunk))

    scores.sort(key=lambda item: item[0], reverse=True)

    # Prefer the single strongest textbook for the question. Cross-PDF matches are
    # allowed only as low-ranked fallback evidence, not as equal subject sources.
    document_scores: Counter[str] = Counter()
    for score, chunk in scores:
        document_scores[chunk["document_id"]] += score

    if forced_filename:
        forced_document = next(
            (chunk["document_id"] for chunk in index if chunk["filename"] == forced_filename),
            None,
        )
        strongest_document = forced_document or (document_scores.most_common(1)[0][0] if document_scores else None)
    else:
        strongest_document = document_scores.most_common(1)[0][0] if document_scores else None
    strongest_score = document_scores[strongest_document] if strongest_document else 0.0

    selected: list[tuple[float, dict[str, Any]]] = []
    for score, chunk in scores:
        if chunk["document_id"] == strongest_document:
            selected.append((score, chunk))
            if len(selected) == TOP_K:
                break

    if not selected:
        selected = scores[:TOP_K]

    if strongest_document:
        for score, chunk in scores:
            if chunk["document_id"] == strongest_document:
                continue
            if score >= strongest_score * 0.55:
                if len(selected) < TOP_K:
                    selected.append((score, chunk))

    return [
        {
            "text": chunk["text"],
            "metadata": {
                "filename": chunk["filename"],
                "page": chunk["page"],
                "document_id": chunk["document_id"],
            },
            "distance": 1.0 - score,
        }
        for score, chunk in selected
    ]


async def generate_answer(question: str, context: list[dict[str, Any]]) -> str:
    provider = os.getenv("SLM_PROVIDER", "ollama").lower()
    model = os.getenv("SLM_MODEL", "qwen2.5:1.5b")
    context_text = "\n\n".join(
        f"[Source: {item['metadata']['filename']}, page {item['metadata']['page']}]\n{item['text']}"
        for item in context
    )
    system_prompt = (
        "You are VTU Study AI, a strict closed-book academic responder. Use ONLY the supplied PDF excerpts. "
        "Do not use prior knowledge, common knowledge, guesses, internet facts, examples, formulas, or explanations "
        "that are not explicitly stated or directly supported by the excerpts. "
        "If the excerpts do not establish the student's answer, respond exactly: "
        "This information is not available in the uploaded textbooks."
        "Never add any fact, source, textbook name, author, page number, equation, or citation not supplied as an exact "
        "[Source: filename, page N] marker. Before answering, verify every sentence against the excerpts. "
        "Format the answer interactively and only from the evidence: "
        "1) start with a short plain-language definition or summary; "
        "2) use clear numbered steps or bullets for key ideas; "
        "3) include a Markdown table only if the source supports distinct categories or values; "
        "4) end with a 'Self-Check' section containing 2 short questions and one concise answer for each, all directly supported by the excerpts. "
        "For quiz requests, generate the requested number of MCQs. Number them sequentially. For each question, provide exactly four choices labeled A, B, C, D and mark exactly one correct choice. "
        "Then add '### Reveal Answers' with exactly the requested number of answer lines, each with the source marker. "
        "Never create quiz facts or distractors unsupported by the excerpts. If the supplied excerpts do not support 5 distinct reliable questions, respond exactly: 'This material does not contain enough evidence to create a 5-question quiz.' "
        "Add source markers after relevant statements. Never draw or generate diagrams."
    )
    user_prompt = f"Retrieved PDF excerpts:\n{context_text}\n\nStudent question:\n{question}"

    if provider == "ollama":
        base_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
        async with httpx.AsyncClient(timeout=180) as client:
            response = await client.post(
                f"{base_url}/api/chat",
                json={
                    "model": model,
                    "stream": False,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                },
            )
            response.raise_for_status()
            return response.json()["message"]["content"]

    if provider == "openai_compatible":
        base_url = os.getenv("SLM_BASE_URL", "").rstrip("/")
        api_key = os.getenv("SLM_API_KEY", "")
        if not base_url:
            raise HTTPException(status_code=503, detail="SLM_BASE_URL is required for this provider.")
        async with httpx.AsyncClient(timeout=180) as client:
            response = await client.post(
                f"{base_url}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"} if api_key else {},
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": 0.2,
                },
            )
            response.raise_for_status()
            return response.json()["choices"][0]["message"]["content"]

    raise HTTPException(status_code=500, detail="SLM_PROVIDER must be 'ollama' or 'openai_compatible'.")


def parse_loose_quiz(text: str, matches: list[dict[str, Any]]) -> list[dict[str, Any]]:
    questions: list[dict[str, Any]] = []
    question_matches = list(re.finditer(r'"question"\s*:\s*"((?:[^"\\]|\\.)*)"', text))
    option_blocks = list(re.finditer(r'"options"\s*:\s*\[(.*?)\]', text, re.DOTALL))
    correct_matches = list(re.finditer(r'"correctIndex"\s*:\s*(\d)', text))
    page_matches = list(re.finditer(r'"sourcePage"\s*:\s*(\d+)', text))
    filename_matches = list(re.finditer(r'"sourceFilename"\s*:\s*"((?:[^"\\]|\\.)*)"', text))

    for index, question_match in enumerate(question_matches):
        if index >= len(option_blocks):
            break
        raw_options = re.findall(r'"((?:[^"\\]|\\.)*)"', option_blocks[index].group(1))
        if len(raw_options) != 4:
            continue
        correct_index = int(correct_matches[index].group(1)) if index < len(correct_matches) else 0
        correct_index = max(0, min(3, correct_index))
        source = matches[index % len(matches)]["metadata"] if matches else {}
        source_page = int(page_matches[index].group(1)) if index < len(page_matches) else source.get("page")
        source_filename = filename_matches[index].group(1) if index < len(filename_matches) else source.get("filename")
        if not source_filename:
            source_filename = source.get("filename")
        if not source_page:
            source_page = source.get("page")
        questions.append({
            "question": question_match.group(1),
            "options": raw_options,
            "correctIndex": correct_index,
            "explanation": "Answer from the retrieved textbook excerpt.",
            "sourcePage": source_page,
            "sourceFilename": source_filename,
            "citation": {
                "filename": source_filename,
                "page": source_page,
                "documentId": source.get("document_id"),
            } if source else None,
        })
    return questions


async def generate_quiz(context: list[dict[str, Any]], question_count: int, topic: str) -> dict[str, Any]:
    provider = os.getenv("SLM_PROVIDER", "ollama").lower()
    model = os.getenv("SLM_MODEL", "qwen2.5:1.5b")
    context_text = "\n\n".join(
        f"[Source: {item['metadata']['filename']}, page {item['metadata']['page']}]\n{item['text']}"
        for item in context[:12]
    )
    system_prompt = (
        f"Create exactly {question_count} multiple-choice questions using only the supplied PDF excerpts. "
        f"Focus only on this topic: {topic}. "
        "Output Q1. through Q5. Only use statements and facts written in the excerpts. "
        "Give exactly A, B, C, D choices under every question and label exactly one correct choice. "
        f"After the questions, add 'Reveal Answers' and exactly {question_count} answer lines numbered 1-{question_count}. "
        "Every correct answer line must include the exact source marker from the excerpts. "
        "Do not add external facts or unsupported distractors. Also return valid JSON only in a final code block labeled json_quiz. "
        "The JSON must contain exactly: {\"questions\":[{\"question\":\"text\",\"options\":[\"A\",\"B\",\"C\",\"D\"],\"correctIndex\":0,\"sourcePage\":1,\"sourceFilename\":\"filename.pdf\",\"explanation\":\"short source-grounded explanation\"}]}. "
        "If reliable questions are impossible, "
        "respond exactly: This material does not contain enough evidence to create a 5-question quiz."
    )
    async with httpx.AsyncClient(timeout=180) as client:
        if provider == "ollama":
            base_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
            response = await client.post(
                f"{base_url}/api/chat",
                json={
                    "model": model,
                    "stream": False,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": f"Create the quiz from these excerpts:\n{context_text}"},
                    ],
                },
            )
            response.raise_for_status()
            text = response.json()["message"]["content"]
            quiz_match = re.search(r"```(?:json_quiz|json)\s*(.*?)\s*```", text, re.DOTALL | re.IGNORECASE)
            if quiz_match:
                try:
                    parsed = json.loads(quiz_match.group(1))
                    return {"text": text, "quiz": parsed.get("questions", [])}
                except json.JSONDecodeError:
                    pass
            loose_quiz = parse_loose_quiz(text, context)
            if loose_quiz:
                return {"text": text, "quiz": loose_quiz}
            return {"text": text, "quiz": []}
    raise HTTPException(status_code=500, detail="A dedicated quiz model is available only through Ollama in this build.")


def parse_text_quiz(text: str, matches: list[dict[str, Any]]) -> list[dict[str, Any]]:
    questions: list[dict[str, Any]] = []
    starts = list(re.finditer(r"(?mi)^\s*(?:Q(?:uestion)?\s*)?[1-9][0-9]?[.):]\s*(.+)$", text))
    for block_index, start_match in enumerate(starts):
        block_start = start_match.end()
        block_end = starts[block_index + 1].start() if block_index + 1 < len(starts) else len(text)
        block = text[block_start:block_end]
        question = start_match.group(1).strip()
        choices: list[str] = []
        correct_index = 0
        answer_match = re.search(r"(?mi)^\s*Answer:\s*([A-D])\b", block)
        if answer_match:
            correct_index = ord(answer_match.group(1).upper()) - ord("A")
        for choice_match in re.finditer(r"(?mi)^\s*([A-D])[).]\s*(.+)$", block):
            choices.append(choice_match.group(2).strip())
            if choice_match.group(1).upper() == chr(ord("A") + correct_index):
                correct_index = len(choices) - 1
        if question and len(choices) == 4:
            source = matches[len(questions) % len(matches)]["metadata"] if matches else {}
            questions.append({
                "question": question,
                "options": choices,
                "correctIndex": correct_index,
                "explanation": "Answer from the retrieved textbook excerpt.",
                "sourcePage": source.get("page"),
                "sourceFilename": source.get("filename"),
                "citation": {
                    "filename": source.get("filename"),
                    "page": source.get("page"),
                    "documentId": source.get("document_id"),
                } if source else None,
            })
    return questions


def extractive_answer(question: str, matches: list[dict[str, Any]]) -> str:
    question_terms = set(meaningful_terms(question))
    required_term_matches = 1 if len(question_terms) <= 1 else min(2, len(question_terms))
    sentences: list[tuple[int, str, dict[str, Any]]] = []

    for match in matches:
        source_marker = f"[Source: {match['metadata']['filename']}, page {match['metadata']['page']}]"
        for sentence in re.split(r"(?<=[.!?])\s+|\n+", match["text"]):
            cleaned = re.sub(r"\s+", " ", sentence).strip(" \t-")
            if len(cleaned) < 25:
                continue
            terms = set(tokenize(cleaned))
            score = sum(1 for term in question_terms if term in terms)
            if score >= required_term_matches:
                sentences.append((score, f"{cleaned} {source_marker}", match))

    if not sentences:
        return ""

    unique: list[tuple[int, str, dict[str, Any]]] = []
    seen: set[str] = set()
    for sentence in sorted(sentences, key=lambda item: item[0], reverse=True):
        key = sentence[1].split("[Source:", 1)[0].strip().lower()
        if key not in seen:
            seen.add(key)
            unique.append(sentence)
        if len(unique) == 5:
            break

    lines = [line for _, line, _ in unique]
    return "Relevant textbook explanation:\n\n" + "\n\n".join(f"- {line}" for line in lines)


@app.post("/api/chat")
async def chat(request: ChatRequest) -> dict[str, Any]:
    latest = next(
        (message.get("text", "") for message in reversed(request.messages) if message.get("sender") == "user"),
        "",
    )
    question = latest.strip()
    if not question:
        raise HTTPException(status_code=400, detail="A student question is required.")

    conversational_responses = {
        "hi": "Hello! Ask me a study question or upload a topic you want explained from your textbooks.",
        "hello": "Hello! I'm ready to help with questions grounded in your uploaded textbooks.",
        "hey": "Hey! What would you like to study from the textbook material?",
        "good morning": "Good morning! Ask me a question from the uploaded textbooks.",
        "good afternoon": "Good afternoon! What textbook topic should we study?",
        "good evening": "Good evening! Share a topic or question from your study material.",
        "thanks": "You're welcome! Ask another textbook question whenever you're ready.",
        "thank you": "You're welcome!",
        "thank you so much": "You're welcome! I'm glad I could help.",
        "ok": "Okay. Ask me another textbook question whenever you're ready.",
        "okay": "Okay. What would you like to study next?",
        "yes": "What textbook topic should we study?",
        "no": "Okay. Ask me when you're ready.",
        "how are you": "I'm ready to help! Ask me a question from the uploaded textbooks.",
        "help": "I can explain concepts, solve textbook-supported exam questions, create textbook-grounded quizzes, and show original pages or diagrams from the uploaded PDFs.",
        "who are you": "I am VTU Study AI, a textbook-grounded academic assistant for the PDFs added to this workspace.",
        "what can you do": "I can answer questions only from the uploaded textbooks, create source-grounded quizzes, show original textbook pages, and abstain when the books do not contain an answer.",
    }
    normalized_question = re.sub(r"[^a-z0-9 ]+", "", question.lower()).strip()

    greeting_intents = ("hi ", "hey ", "hello ")
    if normalized_question.startswith(greeting_intents) or normalized_question in {"hi", "hey", "hello"}:
        normalized_question = "hello"
    if normalized_question.startswith("thank"):
        normalized_question = "thank you"

    if normalized_question in conversational_responses:
        return {"text": conversational_responses[normalized_question], "citations": []}

    index_workspace_pdfs()
    matches = retrieve(question)

    query_terms = meaningful_terms(question)
    evidence_terms = set()
    for match in matches:
        evidence_terms.update(tokenize(match["text"]))
    overlap_terms = set()
    for term in query_terms:
        if any(levenshtein(term, evidence_term) <= 2 for evidence_term in evidence_terms):
            overlap_terms.add(term)
    required_overlap = 1 if len(query_terms) <= 2 else max(MIN_RELEVANT_TERMS, 2)
    subject_name_request = any(alias in normalized_question for alias in SUBJECT_ALIASES)
    if not matches or (not subject_name_request and len(overlap_terms) < required_overlap):
        return {
            "text": "This information is not available in the uploaded textbooks.",
            "citations": [],
        }

    requests_quiz = bool(re.search(r"\b(quiz|mcq|multiple choice|questions)\b", question, re.IGNORECASE))

    requests_original_figure = bool(
        re.search(r"\b(diagram|figure|flowchart|chart|illustration|draw|show me|image|picture|visual|plot|sketch)\b", question, re.IGNORECASE)
    )
    generated_quiz: list[dict[str, Any]] = []

    if requests_quiz:
        try:
            quiz_count_match = re.search(r"(?:generate|create)\s+(?:a\s+)?(\d+)\s*(?:mcq|mcqs|multiple choice|questions)?", question, re.IGNORECASE)
            quiz_count = max(1, min(20, int(quiz_count_match.group(1)) if quiz_count_match else 5))
            quiz_topic_match = re.search(r"(?:on|about|for)\s+(.+?)(?:\.|$)", question, re.IGNORECASE)
            quiz_topic = quiz_topic_match.group(1).strip() if quiz_topic_match else "the retrieved textbook material"
            quiz_result = await generate_quiz(matches, quiz_count, quiz_topic)
            answer = quiz_result["text"]
            generated_quiz = quiz_result["quiz"]
            if not generated_quiz:
                generated_quiz = parse_text_quiz(answer, matches)
        except httpx.HTTPError:
            answer = "This material does not contain enough evidence to create a 5-question quiz."
            generated_quiz = []
    elif requests_original_figure:
        answer = "I don't generate or redraw diagrams. The relevant original textbook page(s) are shown below; open a citation to view the full PDF page."
    else:
        try:
            answer = await generate_answer(question, matches)
        except (httpx.HTTPError, HTTPException):
            answer = extractive_answer(question, matches)
            if not answer:
                answer = "The retrieved passages do not contain enough relevant text to answer this question."

    if requests_quiz:
        requested_count_match = re.search(r"(?:generate|create)\s+(\d+)\s", question, re.IGNORECASE)
        requested_count = int(requested_count_match.group(1)) if requested_count_match else 5
        requested_count = max(1, min(20, requested_count))

        question_count_found = len(re.findall(r"(?mi)^\s*(?:Q(?:uestion)?\s*)?[1-9][0-9]?[.):]", answer))
        reveal_count = len(re.findall(r"(?mi)^\s*[1-9][0-9]?[.):]", answer.split("Reveal Answers", 1)[-1])) if "Reveal Answers" in answer else 0
        inline_answers = re.findall(r"(?mi)^\s*Answer:\s*([A-D])\s*$", answer)

        if reveal_count < requested_count and len(inline_answers) == requested_count:
            answer = re.sub(r"(?mi)^Reveal Answers:\s*$", "", answer).strip()
            answer += "\n\n### Reveal Answers\n" + "\n".join(
                f"{index}. {choice}" for index, choice in enumerate(inline_answers, 1)
            )
            reveal_count = requested_count

        if question_count_found < requested_count or reveal_count < requested_count:
            answer = f"This material does not contain enough evidence to create a {requested_count}-question quiz."
            matches = []

    if requests_quiz and "This material does not contain enough evidence" in answer:
        matches = []
    citations = list({
        (item["metadata"]["document_id"], item["metadata"]["page"]): {
            "filename": item["metadata"]["filename"],
            "page": item["metadata"]["page"],
            "documentId": item["metadata"]["document_id"],
            "imageUrl": f"/api/documents/{item['metadata']['document_id']}/pages/{item['metadata']['page']}/image",
        }
        for item in matches
    }.values())
    result: dict[str, Any] = {"text": answer, "citations": citations}
    if requests_quiz:
        result["quiz"] = generated_quiz
    return result
    return {"text": answer, "citations": citations}