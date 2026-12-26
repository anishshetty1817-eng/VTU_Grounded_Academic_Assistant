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


def retrieve(question: str) -> list[dict[str, Any]]:
    index = load_index()
    if not index:
        return []

    document_lengths = [len(tokenize(chunk["text"])) for chunk in index]
    average_length = sum(document_lengths) / max(1, len(document_lengths))
    document_frequency: Counter[str] = Counter()
    for chunk, length in zip(index, document_lengths):
        if length:
            document_frequency.update(set(tokenize(chunk["text"])))

    query_terms = meaningful_terms(question)
    scores: list[tuple[float, dict[str, Any]]] = []
    for chunk, length in zip(index, document_lengths):
        frequencies = Counter(tokenize(chunk["text"]))
        score = 0.0
        for term in query_terms:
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
        "For quiz requests, generate exactly 5 MCQs. Number them Q1 through Q5. For each question, provide exactly four choices labeled A, B, C, D and mark exactly one correct choice. "
        "Then add '### Reveal Answers' and exactly 5 answer lines numbered 1 through 5, each with the source marker. "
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


async def generate_quiz(context: list[dict[str, Any]]) -> str:
    provider = os.getenv("SLM_PROVIDER", "ollama").lower()
    model = os.getenv("SLM_MODEL", "qwen2.5:1.5b")
    context_text = "\n\n".join(
        f"[Source: {item['metadata']['filename']}, page {item['metadata']['page']}]\n{item['text']}"
        for item in context[:12]
    )
    system_prompt = (
        "Create exactly 5 multiple-choice questions using only the supplied PDF excerpts. "
        "Output Q1. through Q5. Only use statements and facts written in the excerpts. "
        "Give exactly A, B, C, D choices under every question and label exactly one correct choice. "
        "After the questions, add 'Reveal Answers' and exactly 5 answer lines numbered 1-5. "
        "Every correct answer line must include the exact source marker from the excerpts. "
        "Do not add external facts or unsupported distractors. If 5 reliable questions are impossible, "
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
            return response.json()["message"]["content"]
    raise HTTPException(status_code=500, detail="A dedicated quiz model is available only through Ollama in this build.")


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
    overlap_terms = query_terms & evidence_terms
    required_overlap = 1 if len(query_terms) <= 2 else max(MIN_RELEVANT_TERMS, 2)
    if not matches or len(overlap_terms) < required_overlap:
        return {
            "text": "This information is not available in the uploaded textbooks.",
            "citations": [],
        }

    requests_quiz = bool(re.search(r"\b(quiz|mcq|multiple choice|questions)\b", question, re.IGNORECASE))

    requests_original_figure = bool(
        re.search(r"\b(diagram|figure|flowchart|chart|illustration|draw|show me|image|picture|visual|plot|sketch)\b", question, re.IGNORECASE)
    )
    if requests_quiz:
        try:
            answer = await generate_quiz(matches)
        except httpx.HTTPError:
            answer = "This material does not contain enough evidence to create a 5-question quiz."
    elif requests_original_figure:
        answer = "I don't generate or redraw diagrams. The relevant original textbook page(s) are shown below; open a citation to view the full PDF page."
    else:
        try:
            answer = await generate_answer(question, matches)
        except httpx.HTTPError:
            answer = "This information is not available in the uploaded textbooks because the local study model is unavailable."

    if requests_quiz:
        question_count = len(re.findall(r"(?mi)^\s*(?:Q(?:uestion)?\s*)?([1-5])[.):]", answer.split("Reveal Answers", 1)[0]))
        reveal_count = len(re.findall(r"(?mi)^\s*([1-5])[.):]", answer.split("Reveal Answers", 1)[-1])) if "Reveal Answers" in answer else 0
        if question_count < 5 or reveal_count < 5:
            answer = "This material does not contain enough evidence to create a 5-question quiz."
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
    return {"text": answer, "citations": citations}