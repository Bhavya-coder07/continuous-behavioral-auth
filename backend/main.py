from fastapi import FastAPI

# Initialize the FastAPI application
app = FastAPI(
    title="Continuous Behavioral Authentication API",
    description="Backend for session-wide identity verification using keystroke, mouse, and camera dynamics.",
    version="0.1.0",
)


@app.get("/")
def health_check():
    """Simple endpoint to verify the server is running."""
    return {
        "status": "running",
        "message": "Continuous Authentication Backend is active."
    }


@app.get("/api/ping")
def ping():
    """Test endpoint to verify API routing."""
    return {"reply": "pong"}