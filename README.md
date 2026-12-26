# VTU Study AI

VTU Study AI answers academic questions from manually uploaded textbook PDFs. Its retrieval service extracts page text with PyMuPDF, chunks it, embeds it with Sentence Transformers, and stores vectors in persistent ChromaDB. A separately configured pretrained SLM (Qwen through Ollama by default) receives only the retrieved passages. Quizzes are generated from those passages. Diagram and flowchart requests show original rendered pages from the uploaded PDFs; the app does not generate or redraw textbook figures. If relevant passages are not found, the service abstains.

## Run locally

Prerequisites: Node.js, Python 3.10+, Tesseract OCR, and Ollama for local inference. Python 3.11 is recommended.

1. Install frontend dependencies with `npm install`.
2. Create a Python virtual environment with `python -m venv .venv`, activate it (`.venv\\Scripts\\Activate.ps1` in PowerShell), then install dependencies with `pip install -r rag_service/requirements.txt`.
3. Copy `.env.example` to `.env`, change `APP_USERNAME` and `APP_PASSWORD`, and adjust the model settings if needed. Do not commit `.env`.
4. Install Tesseract OCR for Windows. If your device requires administrator approval, ask your administrator to install it.
5. Start Ollama and download a pretrained instruct model, for example `ollama pull qwen2.5:3b`.
6. In one terminal run `python -m uvicorn rag_service.main:app --host 127.0.0.1 --port 8000`.
7. In another terminal run `npm run dev` and open the URL it prints.
8. Copy your textbook PDF files into the workspace's `textbooks/` folder. Sign in with the username and password from `.env`, click **Textbook PDFs** or **Scan textbooks folder**, then choose **Scan folder and refresh index**. Image-only pages are OCR'd during indexing.

The first service start downloads the configured embedding model. Add or remove source PDFs only in `textbooks/`; the app itself has no PDF upload endpoint. Original PDFs are kept in `textbooks/`, a content-addressed working copy is stored in the Git-ignored `rag_data/pdfs/` folder, and Chroma data is stored in `rag_data/chroma/`. Citations open the corresponding PDF page; figure requests also display retrieved original page images. New files are indexed when you refresh the folder or ask a question.

Authentication is single-account: set a private `APP_USERNAME` and `APP_PASSWORD` in `.env`. Sessions use an HttpOnly cookie and expire after eight hours; restarting the app invalidates active sessions.

## Model configuration

The default provider is local Ollama using `qwen2.5:3b`. Change `SLM_MODEL` to another Ollama-compatible pretrained instruct model without changing retrieval. To use a cloud or self-hosted OpenAI-compatible endpoint, set `SLM_PROVIDER=openai_compatible`, `SLM_BASE_URL`, `SLM_MODEL`, and optionally `SLM_API_KEY`. Academic answers are still grounded by the local uploaded-PDF retrieval step; no web search is used.

Sentence Transformers and Chroma are separate from the SLM provider. `EMBEDDING_MODEL`, `RAG_TOP_K`, `RAG_MAX_DISTANCE`, chunk size, and overlap can be tuned independently.

## Fine-tuning stage

Fine-tuning is intentionally deferred until PDF retrieval and answer abstention have been evaluated. The later workflow should prepare a VTU Q&A style dataset, split it into train/validation/test sets, LoRA/QLoRA fine-tune the chosen pretrained SLM for explanation and exam formatting, and compare the base and adapted models on the same held-out questions. Fine-tuning changes response style; it must not replace PDF retrieval, page citations, or the abstention rule.
