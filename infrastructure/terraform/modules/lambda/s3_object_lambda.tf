locals {
  zip_path = local.package_type == "zip" ? "${path.root}/${var.function_zip_file}" : null
  zip_hash = local.zip_path == null ? null : filebase64sha256(local.zip_path)
}

resource "aws_s3_object" "lambda" {
  count  = local.package_type == "zip" ? 1 : 0
  bucket = var.function_s3_bucket
  key    = "${local.csi}.zip"
  source = local.zip_path

  source_hash = local.zip_hash

  metadata = {
    hash     = local.zip_hash
    function = local.csi
    commit   = try(data.external.git_commit.result["sha"], "null")
  }

  lifecycle {
    ignore_changes = [
      metadata["commit"]
    ]
  }
}
