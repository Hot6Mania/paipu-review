use std::fmt;

#[derive(Debug, Clone)]
pub enum RiichiError {
    InvalidTile { message: String },
    InvalidAction { message: String },
    InvalidGameState { message: String },
    ReplayError { message: String },
    SerializationError { message: String },
    Parse { input: String, message: String },
}

impl fmt::Display for RiichiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTile { message } => write!(f, "Invalid tile: {message}"),
            Self::InvalidAction { message } => write!(f, "Invalid action: {message}"),
            Self::InvalidGameState { message } => write!(f, "Invalid game state: {message}"),
            Self::ReplayError { message } => write!(f, "Replay error: {message}"),
            Self::SerializationError { message } => write!(f, "Serialization error: {message}"),
            Self::Parse { input, message } => write!(f, "Parse error ({input}): {message}"),
        }
    }
}

impl std::error::Error for RiichiError {}

pub type RiichiResult<T> = Result<T, RiichiError>;
