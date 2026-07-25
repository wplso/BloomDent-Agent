# Model files

This repository includes the two checkpoints used by the API:

- `maskrcnn_mobilenet_v3_large_fpn_tight_best.pt`
- `mobilenet_v3_small.pt`

They are committed as regular Git files to keep one-time team setup simple. Future model
versions should use Git LFS or external artifact storage to avoid growing Git history.
Use `SEGMENTATION_MODEL_PATH` and `CARIES_MODEL_PATH` to override their locations.

The caries checkpoint packages its `model` state dict, validation-selected `threshold`, and
training `config`. The API uses the packaged threshold by default; set `CARIES_THRESHOLD`
only when an explicit runtime override is required.
