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
