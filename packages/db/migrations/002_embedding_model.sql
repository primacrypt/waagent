-- Which embedding provider/model produced each vector. Vectors from different models are not
-- comparable, so search only uses rows of the current model; re-indexing fills the rest.
ALTER TABLE knowledge_chunks ADD COLUMN embedding_model text;
ALTER TABLE style_examples ADD COLUMN embedding_model text;
CREATE INDEX knowledge_chunks_model ON knowledge_chunks (embedding_model);
CREATE INDEX style_examples_model ON style_examples (embedding_model);
