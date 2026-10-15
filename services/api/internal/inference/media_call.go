package inference

import "context"

// Fanout workers cannot let an adapter panic escape the request's recovery
// boundary. A panic may happen after purchase, so its charge remains unknown.
func callImageProvider(ctx context.Context, provider ImageGenerator, request ImageRequest) (result ImageResult, err error) {
	defer func() {
		if recover() != nil {
			err = &Error{Kind: KindInternal}
		}
	}()
	return provider.GenerateImage(ctx, request)
}
