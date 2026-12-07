import { ContentGutters } from "@/src/components/gutters";
import { parseInt } from "lodash";
import { IonContent, IonHeader, IonToolbar } from "@ionic/react";
import { UserDropdown } from "@/src/components/nav";
import { PageTitle } from "@/src/components/page-title";
import { useParams } from "@/src/routing";
import { useAuth } from "@/src/stores/auth";
import { Page } from "../../components/page";
import { ToolbarBackButton } from "@/src/components/toolbar/toolbar-back-button";
import { ToolbarTitle } from "@/src/components/toolbar/toolbar-title";
import { ToolbarButtons } from "@/src/components/toolbar/toolbar-buttons";
import {
  useDeleteImageMutation,
  useMediaUploadsQuery,
  useSoftware,
} from "@/src/queries";
import { Button } from "@/src/components/ui/button";
import { RelativeTime } from "@/src/components/relative-time";
import { useConfirmationAlert } from "@/src/hooks";
import { Section, SectionItem } from "./shared-components";
import { Trash } from "@/src/components/icons";
import { supportsMediaUploads } from "@/src/apis/support";
import { isVideoUrl } from "@/src/lib/video";
import { Schemas } from "@/src/apis/api-blueprint";

const PREVIEW_SIZE = 256;

function MediaPreview({ url }: { url: string }) {
  const className = "h-20 w-28 shrink-0 rounded-md object-cover bg-muted";
  if (isVideoUrl(url)) {
    return (
      <video
        src={url}
        controls
        playsInline
        preload="metadata"
        className={className}
      />
    );
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      <img
        src={`${url}?max_size=${PREVIEW_SIZE}`}
        alt=""
        loading="lazy"
        className={className}
      />
    </a>
  );
}

function deleteMessage(upload: Schemas.MediaUpload) {
  const kind = isVideoUrl(upload.url) ? "video" : "image";
  return `Delete this ${kind}? This can't be undone.`;
}

/**
 * Everything this account uploaded, including files left behind by drafts
 * that were never posted, so they can be deleted from the server.
 */
export default function MediaUploadsPage() {
  const { index: indexStr } = useParams("/settings/media/:index");
  const account = useAuth((s) => s.accounts[parseInt(indexStr)]);
  const software = useSoftware(account);
  const supported = !!account?.jwt && supportsMediaUploads(software);

  const getConfirmation = useConfirmationAlert();
  const mediaUploads = useMediaUploadsQuery({ account });
  const deleteImage = useDeleteImageMutation({ account });

  const uploads = mediaUploads.data?.pages.flatMap((p) => p.uploads) ?? [];

  return (
    <Page notFound={!supported}>
      <PageTitle>Uploaded images and videos</PageTitle>
      <IonHeader>
        <IonToolbar data-tauri-drag-region>
          <ToolbarButtons side="left">
            <ToolbarBackButton />
            <ToolbarTitle size="sm" numRightIcons={1}>
              Uploads
            </ToolbarTitle>
          </ToolbarButtons>
          <ToolbarButtons side="right">
            <UserDropdown />
          </ToolbarButtons>
        </IonToolbar>
      </IonHeader>
      <IonContent fullscreen={true}>
        <ContentGutters className="pt-4 pb-12 max-md:px-3.5">
          <div className="flex flex-1 flex-col gap-9">
            <Section title="UPLOADED IMAGES AND VIDEOS">
              <SectionItem unstyled>
                <p className="text-muted-foreground py-1">
                  Files stay on the server after you upload them, even if you
                  never post them or delete the draft. Files that a post,
                  comment, message or profile still shows can't be deleted.
                </p>
              </SectionItem>

              {uploads.length === 0 && !mediaUploads.isFetching && (
                <SectionItem>
                  <span className="text-muted-foreground italic">
                    No uploads
                  </span>
                </SectionItem>
              )}

              {uploads.map((upload) => (
                <SectionItem key={upload.url}>
                  <div className="flex flex-1 items-center gap-3 min-w-0">
                    <MediaPreview url={upload.url} />
                    <div className="flex flex-col min-w-0 text-sm">
                      <RelativeTime time={upload.createdAt} />
                      {upload.thumbnailForPost && (
                        <span className="text-muted-foreground truncate">
                          Thumbnail of “{upload.thumbnailForPost.title}”
                        </span>
                      )}
                      {upload.inUse && (
                        <span className="text-muted-foreground">
                          In use, can't be deleted
                        </span>
                      )}
                    </div>
                  </div>
                  {!upload.inUse && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Delete upload"
                      disabled={deleteImage.isPending}
                      onClick={() =>
                        getConfirmation({
                          message: deleteMessage(upload),
                          confirmText: "Delete",
                          danger: true,
                        }).then(() => deleteImage.mutate({ url: upload.url }))
                      }
                    >
                      <Trash />
                    </Button>
                  )}
                </SectionItem>
              ))}

              {mediaUploads.hasNextPage && (
                <SectionItem unstyled>
                  <Button
                    variant="outline"
                    className="self-start my-1"
                    disabled={mediaUploads.isFetchingNextPage}
                    onClick={() => mediaUploads.fetchNextPage()}
                  >
                    Load more
                  </Button>
                </SectionItem>
              )}
            </Section>
          </div>
        </ContentGutters>
      </IonContent>
    </Page>
  );
}
